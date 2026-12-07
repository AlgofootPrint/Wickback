//! Tripwire: liquidation cover for perp traders, as binary touch markets.
//!
//! A cover is a YES position on "PRICE touches BARRIER before EXPIRY". It is
//! priced on chain from the live Pyth price and a per-market volatility, fully
//! collateralised by an underwriter vault, and paid out by a permissionless
//! trigger that proves the touch with a Pyth price account.
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount, Transfer};

declare_id!("6bVG5XpoabGQvdaA8KRmQEPkgfTu5WqrYGjCiXrz4DPR");

/// Pyth Solana Receiver program (same ID on mainnet and devnet).
pub const PYTH_RECEIVER: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
pub const USDC_DECIMALS: u8 = 6;
pub const SECONDS_PER_YEAR: f64 = 31_536_000.0;
/// A cover can be triggered until this long after expiry, with a touch that
/// happened inside its window.
pub const TRIGGER_GRACE: i64 = 600;
/// A purchase must be priced from a Pyth update at most this old (sponsored
/// devnet feeds update every ~60-90s when calm). Staleness cannot be
/// exploited because cover only starts once armed (see `arm`).
pub const MAX_PRICE_AGE: i64 = 180;
/// Triggers must be at least this far from the price at purchase (basis
/// points), wider than the oracle's update lag.
pub const MIN_DISTANCE_BPS: i64 = 100;
pub const FAUCET_AMOUNT: u64 = 1_000 * 1_000_000;
pub const FAUCET_COOLDOWN: i64 = 3_600;

#[program]
pub mod tripwire {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, params: ConfigParams) -> Result<()> {
        params.check()?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.usdc_mint = ctx.accounts.usdc_mint.key();
        c.vault = ctx.accounts.vault.key();
        c.share_mint = ctx.accounts.share_mint.key();
        c.max_utilization_bps = params.max_utilization_bps;
        c.spread_bps = params.spread_bps;
        c.min_premium_bps = params.min_premium_bps;
        c.faucet_enabled = params.faucet_enabled;
        c.bump = ctx.bumps.config;
        c.mint_bump = ctx.bumps.usdc_mint;
        c.vault_bump = ctx.bumps.vault;
        c.share_bump = ctx.bumps.share_mint;
        Ok(())
    }

    pub fn update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
        params.check()?;
        let c = &mut ctx.accounts.config;
        c.max_utilization_bps = params.max_utilization_bps;
        c.spread_bps = params.spread_bps;
        c.min_premium_bps = params.min_premium_bps;
        c.faucet_enabled = params.faucet_enabled;
        Ok(())
    }

    pub fn add_market(ctx: Context<AddMarket>, feed_id: [u8; 32], params: MarketParams) -> Result<()> {
        params.check()?;
        let m = &mut ctx.accounts.market;
        m.feed_id = feed_id;
        m.apply(&params);
        m.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn update_market(ctx: Context<UpdateMarket>, params: MarketParams) -> Result<()> {
        params.check()?;
        ctx.accounts.market.apply(&params);
        Ok(())
    }

    /// Configure the dedicated Pacifica evidence signer. This signer is
    /// separate from the protocol admin key and may be rotated by the admin.
    pub fn initialize_pacifica_attestor(
        ctx: Context<InitializePacificaAttestor>, attestor: Pubkey, premium_rate_bps_per_day: u16,
    ) -> Result<()> {
        require!(attestor != Pubkey::default(), TripwireError::InvalidParams);
        require!(premium_rate_bps_per_day > 0 && premium_rate_bps_per_day <= 9_000, TripwireError::InvalidParams);
        ctx.accounts.attestor_config.attestor = attestor;
        ctx.accounts.attestor_config.premium_rate_bps_per_day = premium_rate_bps_per_day;
        ctx.accounts.attestor_config.bump = ctx.bumps.attestor_config;
        Ok(())
    }

    pub fn update_pacifica_attestor(
        ctx: Context<UpdatePacificaAttestor>, attestor: Pubkey, premium_rate_bps_per_day: u16,
    ) -> Result<()> {
        require!(attestor != Pubkey::default(), TripwireError::InvalidParams);
        require!(premium_rate_bps_per_day > 0 && premium_rate_bps_per_day <= 9_000, TripwireError::InvalidParams);
        ctx.accounts.attestor_config.attestor = attestor;
        ctx.accounts.attestor_config.premium_rate_bps_per_day = premium_rate_bps_per_day;
        Ok(())
    }

    /// Devnet only: test USDC, rate-limited per wallet.
    pub fn faucet(ctx: Context<Faucet>) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(config.faucet_enabled, TripwireError::FaucetDisabled);
        let now = Clock::get()?.unix_timestamp;
        let claim = &mut ctx.accounts.claim;
        require!(
            claim.last == 0 || now - claim.last >= FAUCET_COOLDOWN,
            TripwireError::FaucetCooldown
        );
        claim.last = now;
        claim.bump = ctx.bumps.claim;
        let seeds: &[&[u8]] = &[b"config", &[config.bump]];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            FAUCET_AMOUNT,
        )
    }

    /// Devnet only (requires the faucet to be enabled): the admin mints test
    /// USDC to seed the underwriter vault.
    pub fn admin_mint(ctx: Context<AdminMint>, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(config.faucet_enabled, TripwireError::FaucetDisabled);
        require!(amount > 0 && amount <= 1_000_000 * 1_000_000, TripwireError::InvalidAmount);
        let seeds: &[&[u8]] = &[b"config", &[config.bump]];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, TripwireError::InvalidAmount);
        let assets = ctx.accounts.vault.amount;
        let supply = ctx.accounts.share_mint.supply;
        let shares = if supply == 0 || assets == 0 {
            amount
        } else {
            mul_div(amount, supply, assets)?
        };
        require!(shares > 0, TripwireError::InvalidAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.depositor_usdc.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.depositor.to_account_info(),
                },
            ),
            amount,
        )?;
        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.share_mint.to_account_info(),
                    to: ctx.accounts.depositor_shares.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            shares,
        )?;
        emit!(VaultFlow { user: ctx.accounts.depositor.key(), usdc: amount, shares, deposit: true });
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, shares: u64) -> Result<()> {
        require!(shares > 0, TripwireError::InvalidAmount);
        let assets = ctx.accounts.vault.amount;
        let supply = ctx.accounts.share_mint.supply;
        // Exit at worst-case value: every open cover is assumed to pay. A
        // withdrawer cannot leave a coming payout to the remaining underwriters.
        let free = assets.saturating_sub(ctx.accounts.config.locked);
        let amount = mul_div(shares, free, supply)?;
        require!(amount > 0, TripwireError::CapitalLocked);
        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                token::Burn {
                    mint: ctx.accounts.share_mint.to_account_info(),
                    from: ctx.accounts.withdrawer_shares.to_account_info(),
                    authority: ctx.accounts.withdrawer.to_account_info(),
                },
            ),
            shares,
        )?;
        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.withdrawer_usdc.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        emit!(VaultFlow { user: ctx.accounts.withdrawer.key(), usdc: amount, shares, deposit: false });
        Ok(())
    }

    /// Buys cover: pays `payout` USDC if the price touches `barrier` (in the
    /// feed's exponent) before `expiry`. Down covers protect longs, up covers
    /// protect shorts.
    pub fn buy_cover(
        ctx: Context<BuyCover>,
        id: u64,
        direction: u8,
        barrier: i64,
        expiry: i64,
        payout: u64,
        max_premium: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &ctx.accounts.market;
        require!(market.enabled, TripwireError::MarketDisabled);
        require!(direction <= 1, TripwireError::InvalidDirection);
        require!(payout >= 1_000_000 && payout <= market.max_payout, TripwireError::InvalidAmount);
        let duration = expiry.checked_sub(now).ok_or(TripwireError::InvalidExpiry)?;
        require!(
            duration >= market.min_duration && duration <= market.max_duration,
            TripwireError::InvalidExpiry
        );
        // Purchases price only from the market's pinned Pyth price account, so a
        // buyer cannot choose an older (pre-move) update.
        require_keys_eq!(ctx.accounts.price_update.key(), market.price_account, TripwireError::PriceAccountNotPinned);
        let price = read_price(&ctx.accounts.price_update, &market.feed_id)?;
        require!(now - price.publish_time <= MAX_PRICE_AGE, TripwireError::StalePrice);
        require!(barrier > 0 && price.price > 0, TripwireError::InvalidBarrier);
        let gap = (barrier as i128 - price.price as i128).abs();
        require!(gap * 10_000 >= price.price as i128 * MIN_DISTANCE_BPS as i128, TripwireError::TooClose);

        let config = &ctx.accounts.config;
        let premium = quote_premium(
            direction,
            price.price,
            price.conf,
            barrier,
            duration,
            market.vol_bps,
            config.spread_bps,
            config.min_premium_bps,
            payout,
        )?;
        require!(premium <= max_premium, TripwireError::SlippageExceeded);

        // Fully collateralised: every open payout is backed by vault USDC.
        let assets_after = ctx
            .accounts
            .vault
            .amount
            .checked_add(premium)
            .ok_or(TripwireError::MathOverflow)?;
        let locked_after = config.locked.checked_add(payout).ok_or(TripwireError::MathOverflow)?;
        require!(
            (locked_after as u128) * 10_000 <= (assets_after as u128) * (config.max_utilization_bps as u128),
            TripwireError::InsufficientCapacity
        );

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.buyer_usdc.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.buyer.to_account_info(),
                },
            ),
            premium,
        )?;

        let config = &mut ctx.accounts.config;
        config.locked = locked_after;
        config.total_premiums = config.total_premiums.saturating_add(premium);
        config.cover_count = config.cover_count.saturating_add(1);
        let market = &mut ctx.accounts.market;
        market.open_payout = market.open_payout.saturating_add(payout);

        let cover = &mut ctx.accounts.cover;
        cover.owner = ctx.accounts.buyer.key();
        cover.market = market.key();
        cover.payout_account = ctx.accounts.buyer_usdc.key();
        cover.id = id;
        cover.direction = direction;
        cover.barrier = barrier;
        cover.expo = price.expo;
        cover.spot_at_open = price.price;
        cover.priced_at = price.publish_time;
        cover.armed_at = 0;
        cover.start = now;
        cover.expiry = expiry;
        cover.payout = payout;
        cover.premium = premium;
        cover.status = CoverStatus::Active as u8;
        cover.bump = ctx.bumps.cover;
        emit!(CoverBought {
            cover: cover.key(),
            owner: cover.owner,
            market: cover.market,
            direction,
            barrier,
            expo: price.expo,
            spot: price.price,
            expiry,
            payout,
            premium,
        });
        Ok(())
    }

    /// Pacifica API-attested cover. The Pacifica account is required to be the
    /// purchasing wallet. Its settlement path is a distinct account type and
    /// cannot use the Pyth-touch `trigger` instruction.
    pub fn buy_pacifica_cover(
        ctx: Context<BuyPacificaCover>,
        id: u64,
        direction: u8,
        barrier: i64,
        expiry: i64,
        payout: u64,
        max_premium: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &ctx.accounts.market;
        require!(market.enabled, TripwireError::MarketDisabled);
        require!(direction <= 1, TripwireError::InvalidDirection);
        require!(payout >= 1_000_000 && payout <= market.max_payout, TripwireError::InvalidAmount);
        let duration = expiry.checked_sub(now).ok_or(TripwireError::InvalidExpiry)?;
        require!(duration >= market.min_duration && duration <= market.max_duration, TripwireError::InvalidExpiry);
        require_keys_eq!(ctx.accounts.price_update.key(), market.price_account, TripwireError::PriceAccountNotPinned);
        let price = read_price(&ctx.accounts.price_update, &market.feed_id)?;
        require!(now - price.publish_time <= MAX_PRICE_AGE, TripwireError::StalePrice);
        require!(barrier > 0 && price.price > 0, TripwireError::InvalidBarrier);

        // A user-editable price level must not discount event-based coverage.
        // Pacifica cover uses an operator-set per-day rate, prorated by duration.
        let numerator = (payout as u128)
            .checked_mul(ctx.accounts.attestor_config.premium_rate_bps_per_day as u128)
            .and_then(|n| n.checked_mul(duration as u128))
            .ok_or(TripwireError::MathOverflow)?;
        let denominator = 10_000u128 * 86_400u128;
        let premium = u64::try_from(numerator.checked_add(denominator - 1).ok_or(TripwireError::MathOverflow)? / denominator)
            .map_err(|_| error!(TripwireError::MathOverflow))?;
        require!(premium > 0 && premium < payout, TripwireError::InvalidAmount);
        require!(premium <= max_premium, TripwireError::SlippageExceeded);
        let assets_after = ctx.accounts.vault.amount.checked_add(premium).ok_or(TripwireError::MathOverflow)?;
        let locked_after = ctx.accounts.config.locked.checked_add(payout).ok_or(TripwireError::MathOverflow)?;
        require!(
            (locked_after as u128) * 10_000 <= (assets_after as u128) * (ctx.accounts.config.max_utilization_bps as u128),
            TripwireError::InsufficientCapacity
        );
        token::transfer(
            CpiContext::new(ctx.accounts.token_program.to_account_info(), Transfer {
                from: ctx.accounts.buyer_usdc.to_account_info(), to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.buyer.to_account_info(),
            }), premium,
        )?;
        let config = &mut ctx.accounts.config;
        config.locked = locked_after;
        config.total_premiums = config.total_premiums.saturating_add(premium);
        config.cover_count = config.cover_count.saturating_add(1);
        let market = &mut ctx.accounts.market;
        market.open_payout = market.open_payout.saturating_add(payout);
        let cover = &mut ctx.accounts.cover;
        cover.owner = ctx.accounts.buyer.key();
        cover.pacifica_account = ctx.accounts.buyer.key();
        cover.market = market.key();
        cover.payout_account = ctx.accounts.buyer_usdc.key();
        cover.id = id;
        cover.direction = direction;
        cover.barrier = barrier;
        cover.expo = price.expo;
        cover.spot_at_open = price.price;
        cover.start = now;
        cover.expiry = expiry;
        cover.payout = payout;
        cover.premium = premium;
        cover.status = CoverStatus::Active as u8;
        cover.bump = ctx.bumps.cover;
        emit!(PacificaCoverBought {
            cover: cover.key(), owner: cover.owner, market: cover.market, direction,
            barrier, start: now, expiry, payout, premium,
        });
        Ok(())
    }

    /// Settle a Pacifica cover using a liquidation event approved by the
    /// dedicated attestor. The per-account event PDA prevents replaying one
    /// Pacifica history row across multiple policies.
    pub fn settle_pacifica_cover(
        ctx: Context<SettlePacificaCover>,
        event_id: u64,
        event_time: i64,
        cause: u8,
        close_side: u8,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (status, expiry, start, direction, payout, pacifica_account, owner, cover_key) = {
            let cover = &ctx.accounts.cover;
            (cover.status, cover.expiry, cover.start, cover.direction, cover.payout,
             cover.pacifica_account, cover.owner, cover.key())
        };
        require!(status == CoverStatus::Active as u8, TripwireError::NotActive);
        require!(now <= expiry + TRIGGER_GRACE, TripwireError::TooLate);
        require!(event_time >= start && event_time <= expiry, TripwireError::OutsideWindow);
        require!(event_time <= now, TripwireError::InvalidEvent);
        require!(event_id > 0, TripwireError::InvalidEvent);
        require!(cause <= 1, TripwireError::InvalidEvent);
        require!(close_side == direction, TripwireError::InvalidEvent);
        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        token::transfer(
            CpiContext::new_with_signer(ctx.accounts.token_program.to_account_info(), Transfer {
                from: ctx.accounts.vault.to_account_info(), to: ctx.accounts.payout_account.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            }, &[seeds]), payout,
        )?;
        ctx.accounts.config.locked = ctx.accounts.config.locked.saturating_sub(payout);
        ctx.accounts.config.total_payouts = ctx.accounts.config.total_payouts.saturating_add(payout);
        ctx.accounts.market.open_payout = ctx.accounts.market.open_payout.saturating_sub(payout);
        ctx.accounts.cover.status = CoverStatus::Triggered as u8;
        ctx.accounts.cover.settled_time = event_time;
        ctx.accounts.cover.event_id = event_id;
        ctx.accounts.used_event.owner = pacifica_account;
        ctx.accounts.used_event.event_id = event_id;
        ctx.accounts.used_event.bump = ctx.bumps.used_event;
        emit!(PacificaCoverSettled {
            cover: cover_key, owner, event_id, event_time,
            cause, close_side, payout,
        });
        Ok(())
    }

    pub fn expire_pacifica_cover(ctx: Context<ExpirePacificaCover>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cover = &mut ctx.accounts.cover;
        require!(cover.status == CoverStatus::Active as u8, TripwireError::NotActive);
        require!(now > cover.expiry + TRIGGER_GRACE, TripwireError::NotExpired);
        cover.status = CoverStatus::Expired as u8;
        cover.settled_time = now;
        ctx.accounts.config.locked = ctx.accounts.config.locked.saturating_sub(cover.payout);
        ctx.accounts.market.open_payout = ctx.accounts.market.open_payout.saturating_sub(cover.payout);
        emit!(PacificaCoverExpired { cover: cover.key(), owner: cover.owner, payout: cover.payout });
        Ok(())
    }

    /// Permissionless: a cover starts at the first Pyth update published after
    /// its purchase price. If that update shows the price still on the safe
    /// side, the cover is armed. If the barrier was already crossed (the buyer
    /// priced off a stale update after the market had moved), the cover is
    /// voided and the premium refunded: buying on stale prices cannot win.
    pub fn arm(ctx: Context<Arm>) -> Result<()> {
        let cover = &ctx.accounts.cover;
        require!(cover.status == CoverStatus::Active as u8, TripwireError::NotActive);
        require!(cover.armed_at == 0, TripwireError::AlreadyArmed);
        let price = read_price(&ctx.accounts.price_update, &ctx.accounts.market.feed_id)?;
        require!(price.expo == cover.expo, TripwireError::InvalidPrice);
        require!(price.publish_time > cover.priced_at && price.publish_time <= cover.expiry, TripwireError::PriceNotNewer);
        let touched = if cover.direction == 0 { price.price <= cover.barrier } else { price.price >= cover.barrier };
        if !touched {
            let cover = &mut ctx.accounts.cover;
            cover.armed_at = price.publish_time;
            emit!(CoverArmed { cover: cover.key(), price: price.price, publish_time: price.publish_time });
            return Ok(());
        }
        let (premium, payout) = (cover.premium, cover.payout);
        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.payout_account.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            premium,
        )?;
        let config = &mut ctx.accounts.config;
        config.locked = config.locked.saturating_sub(payout);
        config.total_premiums = config.total_premiums.saturating_sub(premium);
        let market = &mut ctx.accounts.market;
        market.open_payout = market.open_payout.saturating_sub(payout);
        let cover = &mut ctx.accounts.cover;
        cover.status = CoverStatus::Voided as u8;
        cover.settled_price = price.price;
        cover.settled_time = price.publish_time;
        emit!(CoverVoided { cover: cover.key(), owner: cover.owner, refund: premium, price: price.price });
        Ok(())
    }

    /// Permissionless: anyone holding a Pyth price account that shows the
    /// barrier was touched after the cover was armed can trigger the payout.
    pub fn trigger(ctx: Context<Trigger>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cover = &ctx.accounts.cover;
        require!(cover.status == CoverStatus::Active as u8, TripwireError::NotActive);
        require!(now <= cover.expiry + TRIGGER_GRACE, TripwireError::TooLate);
        let price = read_price(&ctx.accounts.price_update, &ctx.accounts.market.feed_id)?;
        require!(price.expo == cover.expo, TripwireError::InvalidPrice);
        require!(cover.armed_at > 0, TripwireError::NotArmed);
        require!(
            price.publish_time > cover.armed_at && price.publish_time <= cover.expiry,
            TripwireError::OutsideWindow
        );
        let touched = if cover.direction == 0 {
            price.price <= cover.barrier
        } else {
            price.price >= cover.barrier
        };
        require!(touched, TripwireError::NotTouched);

        let payout = cover.payout;
        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.payout_account.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            payout,
        )?;
        let config = &mut ctx.accounts.config;
        config.locked = config.locked.saturating_sub(payout);
        config.total_payouts = config.total_payouts.saturating_add(payout);
        let market = &mut ctx.accounts.market;
        market.open_payout = market.open_payout.saturating_sub(payout);
        let cover = &mut ctx.accounts.cover;
        cover.status = CoverStatus::Triggered as u8;
        cover.settled_price = price.price;
        cover.settled_time = price.publish_time;
        emit!(CoverTriggered {
            cover: cover.key(),
            owner: cover.owner,
            price: price.price,
            publish_time: price.publish_time,
            payout,
            price_account: ctx.accounts.price_update.key(),
        });
        Ok(())
    }

    /// Permissionless: after the trigger grace period, release the collateral
    /// of an untouched cover back to the vault.
    pub fn expire(ctx: Context<Expire>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cover = &mut ctx.accounts.cover;
        require!(cover.status == CoverStatus::Active as u8, TripwireError::NotActive);
        require!(now > cover.expiry + TRIGGER_GRACE, TripwireError::NotExpired);
        cover.status = CoverStatus::Expired as u8;
        cover.settled_time = now;
        let config = &mut ctx.accounts.config;
        config.locked = config.locked.saturating_sub(cover.payout);
        let market = &mut ctx.accounts.market;
        market.open_payout = market.open_payout.saturating_sub(cover.payout);
        emit!(CoverExpired { cover: cover.key(), owner: cover.owner, payout: cover.payout });
        Ok(())
    }
}

// ---------- pricing ----------

/// Probability that a driftless lognormal price touches the barrier before
/// expiry (reflection principle): p = 2 * N(-ln(distance) / (sigma * sqrt(T))).
pub fn touch_probability(spot: f64, barrier: f64, years: f64, sigma: f64) -> f64 {
    let distance = if barrier < spot { spot / barrier } else { barrier / spot };
    if distance <= 1.0 {
        return 1.0;
    }
    let x = distance.ln() / (sigma * years.sqrt());
    (2.0 * normal_cdf(-x)).min(1.0)
}

/// Standard normal CDF via Abramowitz and Stegun 7.1.26 (|error| < 1.5e-7).
pub fn normal_cdf(x: f64) -> f64 {
    let z = x.abs() / core::f64::consts::SQRT_2;
    let t = 1.0 / (1.0 + 0.327_591_1 * z);
    let poly = t
        * (0.254_829_592
            + t * (-0.284_496_736 + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
    let erf = 1.0 - poly * (-z * z).exp();
    if x >= 0.0 {
        0.5 * (1.0 + erf)
    } else {
        0.5 * (1.0 - erf)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn quote_premium(
    direction: u8,
    price: i64,
    conf: u64,
    barrier: i64,
    duration: i64,
    vol_bps: u32,
    spread_bps: u16,
    min_premium_bps: u16,
    payout: u64,
) -> Result<u64> {
    // Price the cover from the side of the confidence band nearest the
    // barrier, so uncertainty in the oracle is charged to the buyer.
    let conf = conf.min(i64::MAX as u64) as i64;
    let spot = if direction == 0 {
        require!(barrier < price, TripwireError::InvalidBarrier);
        price.saturating_sub(conf)
    } else {
        require!(barrier > price, TripwireError::InvalidBarrier);
        price.saturating_add(conf)
    };
    require!(spot > 0, TripwireError::InvalidPrice);
    let p = touch_probability(
        spot as f64,
        barrier as f64,
        duration as f64 / SECONDS_PER_YEAR,
        vol_bps as f64 / 10_000.0,
    );
    let rate = (p * (1.0 + spread_bps as f64 / 10_000.0)).max(min_premium_bps as f64 / 10_000.0);
    // Near-certain touches are not insurable.
    require!(rate <= 0.9, TripwireError::TooLikely);
    let premium = (payout as f64 * rate).ceil();
    require!(premium.is_finite() && premium >= 1.0 && premium < payout as f64, TripwireError::MathOverflow);
    Ok(premium as u64)
}

fn mul_div(a: u64, b: u64, c: u64) -> Result<u64> {
    require!(c > 0, TripwireError::MathOverflow);
    let v = (a as u128) * (b as u128) / (c as u128);
    u64::try_from(v).map_err(|_| error!(TripwireError::MathOverflow))
}

// ---------- Pyth price account (PriceUpdateV2) ----------

pub struct PythPrice {
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
}

/// Parses a Pyth Solana Receiver `PriceUpdateV2` account. Requires the account
/// to be owned by the receiver program, fully Wormhole-verified, and for the
/// expected feed.
pub fn read_price(account: &AccountInfo, feed_id: &[u8; 32]) -> Result<PythPrice> {
    require_keys_eq!(*account.owner, PYTH_RECEIVER, TripwireError::InvalidPriceAccount);
    let data = account.try_borrow_data()?;
    parse_price_update(&data, feed_id)
}

pub fn parse_price_update(data: &[u8], feed_id: &[u8; 32]) -> Result<PythPrice> {
    // discriminator (8) + write_authority (32) + verification_level (1 or 2)
    require!(data.len() >= 8 + 32 + 1, TripwireError::InvalidPriceAccount);
    require!(data[..8] == PRICE_UPDATE_V2_DISCRIMINATOR, TripwireError::InvalidPriceAccount);
    let mut o = 40;
    // VerificationLevel: Partial { num_signatures: u8 } = 0, Full = 1.
    require!(data[o] == 1, TripwireError::NotFullyVerified);
    o += 1;
    require!(data.len() >= o + 32 + 8 + 8 + 4 + 8, TripwireError::InvalidPriceAccount);
    require!(&data[o..o + 32] == feed_id, TripwireError::WrongFeed);
    o += 32;
    let rd8 = |at: usize| -> [u8; 8] { data[at..at + 8].try_into().unwrap() };
    let price = i64::from_le_bytes(rd8(o));
    let conf = u64::from_le_bytes(rd8(o + 8));
    let expo = i32::from_le_bytes(data[o + 16..o + 20].try_into().unwrap());
    let publish_time = i64::from_le_bytes(rd8(o + 20));
    Ok(PythPrice { price, conf, expo, publish_time })
}

/// sha256("account:PriceUpdateV2")[..8]
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

// ---------- accounts ----------

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub usdc_mint: Pubkey,
    pub vault: Pubkey,
    pub share_mint: Pubkey,
    pub locked: u64,
    pub total_premiums: u64,
    pub total_payouts: u64,
    pub cover_count: u64,
    pub max_utilization_bps: u16,
    pub spread_bps: u16,
    pub min_premium_bps: u16,
    pub faucet_enabled: bool,
    pub bump: u8,
    pub mint_bump: u8,
    pub vault_bump: u8,
    pub share_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub feed_id: [u8; 32],
    pub symbol: [u8; 12],
    pub vol_bps: u32,
    pub min_duration: i64,
    pub max_duration: i64,
    pub max_payout: u64,
    pub open_payout: u64,
    pub price_account: Pubkey,
    pub enabled: bool,
    pub bump: u8,
}

impl Market {
    fn apply(&mut self, p: &MarketParams) {
        self.symbol = p.symbol;
        self.vol_bps = p.vol_bps;
        self.min_duration = p.min_duration;
        self.max_duration = p.max_duration;
        self.max_payout = p.max_payout;
        self.price_account = p.price_account;
        self.enabled = p.enabled;
    }
}

#[account]
#[derive(InitSpace)]
pub struct Cover {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub payout_account: Pubkey,
    pub id: u64,
    pub direction: u8,
    pub barrier: i64,
    pub expo: i32,
    pub spot_at_open: i64,
    pub start: i64,
    pub expiry: i64,
    pub payout: u64,
    pub premium: u64,
    pub status: u8,
    pub settled_price: i64,
    pub settled_time: i64,
    pub priced_at: i64,
    pub armed_at: i64,
    pub bump: u8,
}

/// Separate account type for covers settled from Pacifica's account history.
/// It intentionally has no Pyth `armed_at` field and is not accepted by the
/// existing price-touch trigger instruction.
#[account]
#[derive(InitSpace)]
pub struct PacificaCover {
    pub owner: Pubkey,
    pub pacifica_account: Pubkey,
    pub market: Pubkey,
    pub payout_account: Pubkey,
    pub id: u64,
    pub direction: u8,
    pub barrier: i64,
    pub expo: i32,
    pub spot_at_open: i64,
    pub start: i64,
    pub expiry: i64,
    pub payout: u64,
    pub premium: u64,
    pub status: u8,
    pub settled_time: i64,
    pub event_id: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct PacificaAttestorConfig {
    pub attestor: Pubkey,
    pub premium_rate_bps_per_day: u16,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UsedPacificaEvent {
    pub owner: Pubkey,
    pub event_id: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct FaucetClaim {
    pub last: i64,
    pub bump: u8,
}

pub enum CoverStatus {
    Active = 0,
    Triggered = 1,
    Expired = 2,
    Voided = 3,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ConfigParams {
    pub max_utilization_bps: u16,
    pub spread_bps: u16,
    pub min_premium_bps: u16,
    pub faucet_enabled: bool,
}

impl ConfigParams {
    fn check(&self) -> Result<()> {
        require!(
            self.max_utilization_bps > 0 && self.max_utilization_bps <= 10_000,
            TripwireError::InvalidParams
        );
        require!(self.spread_bps <= 5_000 && self.min_premium_bps <= 5_000, TripwireError::InvalidParams);
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct MarketParams {
    pub price_account: Pubkey,
    pub symbol: [u8; 12],
    pub vol_bps: u32,
    pub min_duration: i64,
    pub max_duration: i64,
    pub max_payout: u64,
    pub enabled: bool,
}

impl MarketParams {
    fn check(&self) -> Result<()> {
        require!(self.vol_bps >= 500 && self.vol_bps <= 50_000, TripwireError::InvalidParams);
        require!(
            self.min_duration >= 60 && self.max_duration >= self.min_duration && self.max_duration <= 90 * 86_400,
            TripwireError::InvalidParams
        );
        require!(self.max_payout >= 1_000_000, TripwireError::InvalidParams);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, seeds = [b"usdc"], bump, mint::decimals = USDC_DECIMALS, mint::authority = config)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"shares"], bump, mint::decimals = USDC_DECIMALS, mint::authority = config)]
    pub share_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"vault"], bump, token::mint = usdc_mint, token::authority = config)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(feed_id: [u8; 32])]
pub struct AddMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    #[account(init, payer = admin, space = 8 + Market::INIT_SPACE, seeds = [b"market", feed_id.as_ref()], bump)]
    pub market: Account<'info, Market>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"market", market.feed_id.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct Faucet<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut, token::mint = usdc_mint)]
    pub destination: Account<'info, TokenAccount>,
    #[account(init_if_needed, payer = user, space = 8 + FaucetClaim::INIT_SPACE, seeds = [b"faucet", user.key().as_ref()], bump)]
    pub claim: Account<'info, FaucetClaim>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminMint<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    #[account(mut, address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut, token::mint = usdc_mint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub depositor: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.share_mint)]
    pub share_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = depositor)]
    pub depositor_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint)]
    pub depositor_shares: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub withdrawer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.share_mint)]
    pub share_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = config.usdc_mint)]
    pub withdrawer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint, token::authority = withdrawer)]
    pub withdrawer_shares: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct BuyCover<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"market", market.feed_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: parsed and validated by `read_price` (owner, verification, feed).
    pub price_update: UncheckedAccount<'info>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = buyer)]
    pub buyer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = buyer,
        space = 8 + Cover::INIT_SPACE,
        seeds = [b"cover", buyer.key().as_ref(), &id.to_le_bytes()],
        bump
    )]
    pub cover: Box<Account<'info, Cover>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct BuyPacificaCover<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [b"pacifica_attestor"], bump = attestor_config.bump)]
    pub attestor_config: Account<'info, PacificaAttestorConfig>,
    #[account(mut, seeds = [b"market", market.feed_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    /// CHECK: parsed and validated by `read_price` (owner, verification, feed).
    pub price_update: UncheckedAccount<'info>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = buyer)]
    pub buyer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = buyer, space = 8 + PacificaCover::INIT_SPACE,
        seeds = [b"pacifica_cover", buyer.key().as_ref(), &id.to_le_bytes()], bump)]
    pub cover: Box<Account<'info, PacificaCover>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializePacificaAttestor<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + PacificaAttestorConfig::INIT_SPACE, seeds = [b"pacifica_attestor"], bump)]
    pub attestor_config: Account<'info, PacificaAttestorConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdatePacificaAttestor<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"pacifica_attestor"], bump = attestor_config.bump)]
    pub attestor_config: Account<'info, PacificaAttestorConfig>,
}

#[derive(Accounts)]
#[instruction(event_id: u64)]
pub struct SettlePacificaCover<'info> {
    #[account(mut)]
    pub attestor: Signer<'info>,
    #[account(seeds = [b"pacifica_attestor"], bump = attestor_config.bump, constraint = attestor.key() == attestor_config.attestor @ TripwireError::UnauthorizedAttestor)]
    pub attestor_config: Account<'info, PacificaAttestorConfig>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = cover.market)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"pacifica_cover", cover.owner.as_ref(), &cover.id.to_le_bytes()], bump = cover.bump)]
    pub cover: Box<Account<'info, PacificaCover>>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = cover.payout_account)]
    pub payout_account: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = attestor, space = 8 + UsedPacificaEvent::INIT_SPACE,
        seeds = [b"pacifica_event", cover.pacifica_account.as_ref(), &event_id.to_le_bytes()], bump)]
    pub used_event: Account<'info, UsedPacificaEvent>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExpirePacificaCover<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = cover.market)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, seeds = [b"pacifica_cover", cover.owner.as_ref(), &cover.id.to_le_bytes()], bump = cover.bump)]
    pub cover: Box<Account<'info, PacificaCover>>,
}

#[derive(Accounts)]
pub struct Trigger<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = cover.market)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut)]
    pub cover: Box<Account<'info, Cover>>,
    /// CHECK: parsed and validated by `read_price` (owner, verification, feed).
    pub price_update: UncheckedAccount<'info>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = cover.payout_account)]
    pub payout_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Same accounts as `Trigger`, but the price must come from the market's
/// pinned Pyth account, so nobody can arm with a self-posted older update.
#[derive(Accounts)]
pub struct Arm<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = cover.market)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut)]
    pub cover: Box<Account<'info, Cover>>,
    /// CHECK: pinned to the market's price account; parsed by `read_price`.
    #[account(address = market.price_account @ TripwireError::PriceAccountNotPinned)]
    pub price_update: UncheckedAccount<'info>,
    #[account(mut, address = config.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = cover.payout_account)]
    pub payout_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Expire<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = cover.market)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut)]
    pub cover: Box<Account<'info, Cover>>,
}

// ---------- events and errors ----------

#[event]
pub struct CoverBought {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub market: Pubkey,
    pub direction: u8,
    pub barrier: i64,
    pub expo: i32,
    pub spot: i64,
    pub expiry: i64,
    pub payout: u64,
    pub premium: u64,
}

#[event]
pub struct CoverTriggered {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub price: i64,
    pub publish_time: i64,
    pub payout: u64,
    pub price_account: Pubkey,
}

#[event]
pub struct CoverArmed {
    pub cover: Pubkey,
    pub price: i64,
    pub publish_time: i64,
}

#[event]
pub struct CoverVoided {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub refund: u64,
    pub price: i64,
}

#[event]
pub struct CoverExpired {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub payout: u64,
}

#[event]
pub struct PacificaCoverBought {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub market: Pubkey,
    pub direction: u8,
    pub barrier: i64,
    pub start: i64,
    pub expiry: i64,
    pub payout: u64,
    pub premium: u64,
}

#[event]
pub struct PacificaCoverSettled {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub event_id: u64,
    pub event_time: i64,
    pub cause: u8,
    pub close_side: u8,
    pub payout: u64,
}

#[event]
pub struct PacificaCoverExpired {
    pub cover: Pubkey,
    pub owner: Pubkey,
    pub payout: u64,
}

#[event]
pub struct VaultFlow {
    pub user: Pubkey,
    pub usdc: u64,
    pub shares: u64,
    pub deposit: bool,
}

#[error_code]
pub enum TripwireError {
    #[msg("Invalid parameters")]
    InvalidParams,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Direction must be 0 (down) or 1 (up)")]
    InvalidDirection,
    #[msg("Barrier must be below the price for down cover and above it for up cover")]
    InvalidBarrier,
    #[msg("Expiry is outside the market's allowed duration")]
    InvalidExpiry,
    #[msg("Market is disabled")]
    MarketDisabled,
    #[msg("Price account is not a Pyth PriceUpdateV2 account")]
    InvalidPriceAccount,
    #[msg("Price update is not fully verified")]
    NotFullyVerified,
    #[msg("Price update is for a different feed")]
    WrongFeed,
    #[msg("Price is stale")]
    StalePrice,
    #[msg("Invalid price")]
    InvalidPrice,
    #[msg("Premium exceeds your maximum")]
    SlippageExceeded,
    #[msg("Touch is too likely to insure")]
    TooLikely,
    #[msg("Trigger is too close to the current price (minimum 1%)")]
    TooClose,
    #[msg("Purchases must use the market's Pyth price account")]
    PriceAccountNotPinned,
    #[msg("Vault capacity exceeded")]
    InsufficientCapacity,
    #[msg("Capital is locked backing open covers")]
    CapitalLocked,
    #[msg("Cover is not active")]
    NotActive,
    #[msg("Cover is not armed yet: it starts at the next Pyth update after purchase")]
    NotArmed,
    #[msg("Cover is already armed")]
    AlreadyArmed,
    #[msg("Arming needs a Pyth update newer than the purchase price")]
    PriceNotNewer,
    #[msg("Trigger window has closed")]
    TooLate,
    #[msg("Price update is outside the cover window")]
    OutsideWindow,
    #[msg("Barrier was not touched by this price")]
    NotTouched,
    #[msg("Cover has not expired")]
    NotExpired,
    #[msg("Faucet is disabled")]
    FaucetDisabled,
    #[msg("Faucet cooldown: try again later")]
    FaucetCooldown,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Invalid Pacifica liquidation event")]
    InvalidEvent,
    #[msg("Pacifica attestor signer is not authorized")]
    UnauthorizedAttestor,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normal_cdf_matches_reference_values() {
        assert!((normal_cdf(0.0) - 0.5).abs() < 1e-7);
        assert!((normal_cdf(1.0) - 0.841_344_746).abs() < 2e-7);
        assert!((normal_cdf(-1.96) - 0.024_997_895).abs() < 2e-7);
    }

    #[test]
    fn touch_probability_behaves() {
        // 10% away, 1 day, 80% vol: small but non-trivial.
        let p = touch_probability(100.0, 90.0, 1.0 / 365.0, 0.8);
        assert!(p > 0.0 && p < 0.05, "{p}");
        // Closer barrier, longer time, higher vol => more likely.
        assert!(touch_probability(100.0, 95.0, 1.0 / 365.0, 0.8) > p);
        assert!(touch_probability(100.0, 90.0, 7.0 / 365.0, 0.8) > p);
        assert!(touch_probability(100.0, 90.0, 1.0 / 365.0, 1.2) > p);
        // Symmetric in log distance for up barriers.
        let up = touch_probability(100.0, 100.0 / 0.9, 1.0 / 365.0, 0.8);
        assert!((up - p).abs() < 1e-12);
    }

    #[test]
    fn premium_charges_confidence_and_floor() {
        let base = quote_premium(0, 6_000_000_000, 0, 5_400_000_000, 86_400, 8_000, 0, 0, 100_000_000).unwrap();
        let wide = quote_premium(0, 6_000_000_000, 50_000_000, 5_400_000_000, 86_400, 8_000, 0, 0, 100_000_000).unwrap();
        assert!(wide > base);
        let floored = quote_premium(0, 6_000_000_000, 0, 1_000_000_000, 3_600, 8_000, 0, 100, 100_000_000).unwrap();
        assert_eq!(floored, 1_000_000);
        assert!(quote_premium(0, 6_000_000_000, 0, 6_100_000_000, 3_600, 8_000, 0, 0, 100_000_000).is_err());
        assert!(quote_premium(1, 6_000_000_000, 0, 5_900_000_000, 3_600, 8_000, 0, 0, 100_000_000).is_err());
        // Barrier a hair away is near-certain and refused.
        assert!(quote_premium(0, 6_000_000_000, 0, 5_999_000_000, 86_400, 8_000, 0, 0, 100_000_000).is_err());
    }

    /// Must equal the browser quote (tests-js/pricing.test.mjs) for the same inputs.
    #[test]
    fn premium_parity_with_frontend() {
        assert_eq!(quote_premium(0, 6_000_000_000, 2_000_000, 5_500_000_000, 86_400, 11_000, 1000, 25, 500_000_000).unwrap(), 72_716_509);
        assert_eq!(quote_premium(1, 4_600_000_000_000, 1_500_000_000, 4_900_000_000_000, 3 * 86_400, 6_000, 1000, 25, 1_000_000_000).unwrap(), 272_686_767);
        assert_eq!(quote_premium(0, 6_000_000_000, 0, 3_000_000_000, 3_600, 8_000, 1000, 25, 100_000_000).unwrap(), 250_000);
    }

    #[test]
    fn parses_real_price_update_layout() {
        let feed = [7u8; 32];
        let mut d = Vec::new();
        d.extend_from_slice(&PRICE_UPDATE_V2_DISCRIMINATOR);
        d.extend_from_slice(&[0u8; 32]);
        d.push(1);
        d.extend_from_slice(&feed);
        d.extend_from_slice(&6_064_831_01i64.to_le_bytes());
        d.extend_from_slice(&1_697_87u64.to_le_bytes());
        d.extend_from_slice(&(-8i32).to_le_bytes());
        d.extend_from_slice(&1_796_500_000i64.to_le_bytes());
        d.extend_from_slice(&[0u8; 40]);
        let p = parse_price_update(&d, &feed).unwrap();
        assert_eq!((p.price, p.conf, p.expo, p.publish_time), (6_064_831_01, 1_697_87, -8, 1_796_500_000));
        assert!(parse_price_update(&d, &[8u8; 32]).is_err());
        let mut partial = d.clone();
        partial[40] = 0;
        assert!(parse_price_update(&partial, &feed).is_err());
    }
}
