//! Integration tests: the compiled Tripwire program (build/tripwire.so) running
//! in LiteSVM, with Pyth PriceUpdateV2 accounts written in the real layout.
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use anchor_spl::associated_token::{get_associated_token_address, spl_associated_token_account};
use anchor_spl::token::spl_token;
use litesvm::LiteSVM;
use solana_sdk::{
    account::Account,
    clock::Clock,
    instruction::Instruction,
    program_pack::Pack,
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_program, sysvar,
    transaction::Transaction,
};
use tripwire::{accounts as acc, instruction as ix, ConfigParams, MarketParams, PYTH_RECEIVER};

const USDC: u64 = 1_000_000;
const EXPO: i32 = -8;
const SOL_FEED: &str = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const T0: i64 = 1_796_500_000;

fn px(usd: f64) -> i64 {
    (usd * 1e8).round() as i64
}
fn feed() -> [u8; 32] {
    let mut f = [0u8; 32];
    for i in 0..32 {
        f[i] = u8::from_str_radix(&SOL_FEED[2 * i..2 * i + 2], 16).unwrap();
    }
    f
}
fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &tripwire::ID).0
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    user: Keypair,
    lp: Keypair,
    price: Pubkey,
    config: Pubkey,
    usdc: Pubkey,
    shares: Pubkey,
    vault: Pubkey,
    market: Pubkey,
}

struct Px {
    price: i64,
    conf: u64,
    publish: i64,
    feed: [u8; 32],
    full: bool,
    owner: Pubkey,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let so = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../build/tripwire.so")).unwrap();
        svm.add_program(tripwire::ID, &so);
        let (admin, user, lp) = (Keypair::new(), Keypair::new(), Keypair::new());
        for k in [&admin, &user, &lp] {
            svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
        }
        let f = feed();
        let mut e = Env {
            svm,
            admin,
            user,
            lp,
            price: Pubkey::new_unique(),
            config: pda(&[b"config"]),
            usdc: pda(&[b"usdc"]),
            shares: pda(&[b"shares"]),
            vault: pda(&[b"vault"]),
            market: pda(&[b"market", &f]),
        };
        e.set_now(T0);
        e
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
    fn set_now(&mut self, t: i64) {
        let mut c = self.svm.get_sysvar::<Clock>();
        c.unix_timestamp = t;
        c.slot += 10;
        self.svm.set_sysvar::<Clock>(&c);
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), String> {
        let tx = Transaction::new_signed_with_payer(ixs, Some(&signers[0].pubkey()), signers, self.svm.latest_blockhash());
        let r = self.svm.send_transaction(tx).map(|_| ()).map_err(|e| e.meta.logs.join("\n"));
        self.svm.expire_blockhash();
        r
    }
    fn ok(&mut self, ixs: &[Instruction], signers: &[&Keypair]) {
        if let Err(logs) = self.send(ixs, signers) {
            panic!("transaction failed:\n{logs}");
        }
    }
    fn fails(&mut self, ixs: &[Instruction], signers: &[&Keypair], needle: &str) {
        match self.send(ixs, signers) {
            Ok(()) => panic!("expected failure containing {needle:?}"),
            Err(logs) => assert!(logs.contains(needle), "expected {needle:?} in logs:\n{logs}"),
        }
    }

    fn set_price(&mut self, p: Px) {
        let mut d = vec![0u8; 134];
        d[..8].copy_from_slice(&tripwire::PRICE_UPDATE_V2_DISCRIMINATOR);
        let mut o = 40;
        if p.full {
            d[o] = 1;
            o += 1;
        } else {
            d[o] = 0;
            d[o + 1] = 3;
            o += 2;
        }
        d[o..o + 32].copy_from_slice(&p.feed);
        o += 32;
        d[o..o + 8].copy_from_slice(&p.price.to_le_bytes());
        d[o + 8..o + 16].copy_from_slice(&p.conf.to_le_bytes());
        d[o + 16..o + 20].copy_from_slice(&EXPO.to_le_bytes());
        d[o + 20..o + 28].copy_from_slice(&p.publish.to_le_bytes());
        self.svm
            .set_account(self.price, Account { lamports: 2_000_000, data: d, owner: p.owner, executable: false, rent_epoch: 0 })
            .unwrap();
    }
    fn price_at(&mut self, usd: f64) {
        let now = self.now();
        self.set_price(Px { price: px(usd), conf: px(0.02) as u64, publish: now, feed: feed(), full: true, owner: PYTH_RECEIVER });
    }

    fn ata(&self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        get_associated_token_address(owner, mint)
    }
    fn balance(&self, addr: &Pubkey) -> u64 {
        spl_token::state::Account::unpack(&self.svm.get_account(addr).unwrap().data).unwrap().amount
    }
    fn fetch<T: AccountDeserialize>(&self, addr: &Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(addr).unwrap().data.as_slice()).unwrap()
    }
    fn cover_pda(&self, owner: &Pubkey, id: u64) -> Pubkey {
        pda(&[b"cover", owner.as_ref(), &id.to_le_bytes()])
    }
    fn pacifica_cover_pda(&self, owner: &Pubkey, id: u64) -> Pubkey {
        pda(&[b"pacifica_cover", owner.as_ref(), &id.to_le_bytes()])
    }
    fn pacifica_attestor_pda(&self) -> Pubkey {
        pda(&[b"pacifica_attestor"])
    }
    fn pacifica_event_pda(&self, owner: &Pubkey, event_id: u64) -> Pubkey {
        pda(&[b"pacifica_event", owner.as_ref(), &event_id.to_le_bytes()])
    }

    fn faucet_ix(&self, k: &Pubkey) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::Faucet {
                user: *k,
                config: self.config,
                usdc_mint: self.usdc,
                destination: self.ata(k, &self.usdc),
                claim: pda(&[b"faucet", k.as_ref()]),
                token_program: spl_token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::Faucet {}.data(),
        }
    }
    fn deposit_ix(&self, k: &Pubkey, amount: u64) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::Deposit {
                depositor: *k,
                config: self.config,
                vault: self.vault,
                share_mint: self.shares,
                depositor_usdc: self.ata(k, &self.usdc),
                depositor_shares: self.ata(k, &self.shares),
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: ix::Deposit { amount }.data(),
        }
    }
    fn withdraw_ix(&self, k: &Pubkey, shares: u64) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::Withdraw {
                withdrawer: *k,
                config: self.config,
                vault: self.vault,
                share_mint: self.shares,
                withdrawer_usdc: self.ata(k, &self.usdc),
                withdrawer_shares: self.ata(k, &self.shares),
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: ix::Withdraw { shares }.data(),
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn buy_ix(&self, k: &Pubkey, id: u64, direction: u8, barrier: i64, duration: i64, payout: u64, max_premium: u64) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::BuyCover {
                buyer: *k,
                config: self.config,
                market: self.market,
                price_update: self.price,
                vault: self.vault,
                buyer_usdc: self.ata(k, &self.usdc),
                cover: self.cover_pda(k, id),
                token_program: spl_token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::BuyCover { id, direction, barrier, expiry: self.now() + duration, payout, max_premium }.data(),
        }
    }
    fn trigger_ix(&self, cover: Pubkey, payout_account: Pubkey) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::Trigger {
                config: self.config,
                market: self.market,
                cover,
                price_update: self.price,
                vault: self.vault,
                payout_account,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: ix::Trigger {}.data(),
        }
    }
    fn arm_ix(&self, cover: Pubkey, payout_account: Pubkey) -> Instruction {
        let mut i = self.trigger_ix(cover, payout_account);
        i.data = ix::Arm {}.data();
        i
    }
    fn expire_ix(&self, cover: Pubkey) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::Expire { config: self.config, market: self.market, cover }.to_account_metas(None),
            data: ix::Expire {}.data(),
        }
    }
    fn update_market_ix(&self, admin: &Pubkey, vol_bps: u32) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::UpdateMarket { admin: *admin, config: self.config, market: self.market }.to_account_metas(None),
            data: ix::UpdateMarket { params: market_params(vol_bps, self.price) }.data(),
        }
    }

    fn initialize_pacifica_attestor_ix(&self, admin: &Pubkey, attestor: Pubkey, rate: u16) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::InitializePacificaAttestor {
                admin: *admin,
                config: self.config,
                attestor_config: self.pacifica_attestor_pda(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::InitializePacificaAttestor { attestor, premium_rate_bps_per_day: rate }.data(),
        }
    }
    fn buy_pacifica_ix(&self, k: &Pubkey, id: u64, direction: u8, expiry: i64, payout: u64) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::BuyPacificaCover {
                buyer: *k,
                config: self.config,
                attestor_config: self.pacifica_attestor_pda(),
                market: self.market,
                price_update: self.price,
                vault: self.vault,
                buyer_usdc: self.ata(k, &self.usdc),
                cover: self.pacifica_cover_pda(k, id),
                token_program: spl_token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::BuyPacificaCover { id, direction, barrier: px(55.0), expiry, payout, max_premium: u64::MAX }.data(),
        }
    }
    fn settle_pacifica_ix(&self, signer: &Pubkey, owner: &Pubkey, id: u64, event_id: u64, event_time: i64, cause: u8, close_side: u8) -> Instruction {
        Instruction {
            program_id: tripwire::ID,
            accounts: acc::SettlePacificaCover {
                attestor: *signer,
                attestor_config: self.pacifica_attestor_pda(),
                config: self.config,
                market: self.market,
                cover: self.pacifica_cover_pda(owner, id),
                vault: self.vault,
                payout_account: self.ata(owner, &self.usdc),
                used_event: self.pacifica_event_pda(owner, event_id),
                token_program: spl_token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::SettlePacificaCover { event_id, event_time, cause, close_side }.data(),
        }
    }

    fn bootstrap(&mut self) {
        let admin = self.admin.pubkey();
        let init = Instruction {
            program_id: tripwire::ID,
            accounts: acc::Initialize {
                admin,
                config: self.config,
                usdc_mint: self.usdc,
                share_mint: self.shares,
                vault: self.vault,
                token_program: spl_token::ID,
                system_program: system_program::ID,
                rent: sysvar::rent::ID,
            }
            .to_account_metas(None),
            data: ix::Initialize {
                params: ConfigParams { max_utilization_bps: 8000, spread_bps: 1000, min_premium_bps: 25, faucet_enabled: true },
            }
            .data(),
        };
        let add = Instruction {
            program_id: tripwire::ID,
            accounts: acc::AddMarket { admin, config: self.config, market: self.market, system_program: system_program::ID }
                .to_account_metas(None),
            data: ix::AddMarket { feed_id: feed(), params: market_params(8000, self.price) }.data(),
        };
        let a = self.admin.insecure_clone();
        self.ok(&[init, add], &[&a]);
        for k in [self.user.insecure_clone(), self.lp.insecure_clone()] {
            let p = k.pubkey();
            let ixs = [
                spl_associated_token_account::instruction::create_associated_token_account(&p, &p, &self.usdc, &spl_token::ID),
                spl_associated_token_account::instruction::create_associated_token_account(&p, &p, &self.shares, &spl_token::ID),
                self.faucet_ix(&p),
            ];
            self.ok(&ixs, &[&k]);
        }
    }
}

fn market_params(vol_bps: u32, price_account: Pubkey) -> MarketParams {
    let mut symbol = [0u8; 12];
    symbol[..3].copy_from_slice(b"SOL");
    MarketParams {
        price_account,
        symbol,
        vol_bps,
        min_duration: 600,
        max_duration: 30 * 86_400,
        max_payout: 10_000 * USDC,
        enabled: true,
    }
}

/// Independent premium reference (same formula, written separately).
fn reference_premium(direction: u8, price: i64, conf: u64, barrier: i64, duration: i64, payout: u64) -> u64 {
    let spot = if direction == 0 { price - conf as i64 } else { price + conf as i64 } as f64;
    let b = barrier as f64;
    let dist = if b < spot { spot / b } else { b / spot };
    let x = dist.ln() / (0.8 * (duration as f64 / 31_536_000.0).sqrt());
    // erfc via the complementary error function series-free approximation.
    let z = x / std::f64::consts::SQRT_2;
    let t = 1.0 / (1.0 + 0.3275911 * z);
    let erfc = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * (-z * z).exp();
    let p = (erfc).min(1.0); // 2 * N(-x) = erfc(x / sqrt 2)
    let rate = (p * 1.1).max(0.0025);
    (payout as f64 * rate).ceil() as u64
}

#[test]
fn full_lifecycle() {
    let mut e = Env::new();
    e.bootstrap();
    let (user, lp) = (e.user.insecure_clone(), e.lp.insecure_clone());
    let (u, l) = (user.pubkey(), lp.pubkey());
    let u_usdc = e.ata(&u, &e.usdc);
    let l_usdc = e.ata(&l, &e.usdc);
    let l_shares = e.ata(&l, &e.shares);
    assert_eq!(e.balance(&u_usdc), 1000 * USDC);

    // Faucet is rate limited.
    let f = e.faucet_ix(&u);
    e.fails(&[f], &[&user], "FaucetCooldown");

    // Underwriter deposits and receives 1:1 shares.
    let d = e.deposit_ix(&l, 1000 * USDC);
    e.ok(&[d], &[&lp]);
    assert_eq!(e.balance(&l_shares), 1000 * USDC);

    // SOL at $60; a long with liquidation at $55 buys $500 of one-day cover.
    e.price_at(60.0);
    let payout = 500 * USDC;
    let before = e.balance(&u_usdc);
    let b = e.buy_ix(&u, 1, 0, px(55.0), 86_400, payout, u64::MAX);
    e.ok(&[b], &[&user]);
    let c1 = e.cover_pda(&u, 1);
    let cover: tripwire::Cover = e.fetch(&c1);
    let expected = reference_premium(0, px(60.0), px(0.02) as u64, px(55.0), 86_400, payout);
    assert!((cover.premium as i64 - expected as i64).abs() <= 1, "premium {} vs reference {}", cover.premium, expected);
    assert!(cover.premium > 0 && cover.premium < payout / 5);
    assert_eq!(e.balance(&u_usdc), before - cover.premium);
    let cfg: tripwire::Config = e.fetch(&e.config);
    assert_eq!(cfg.locked, payout);

    // Cover starts only at the next Pyth update after the purchase price.
    let t = e.trigger_ix(c1, u_usdc);
    let arm = e.arm_ix(c1, u_usdc);
    e.fails(&[t.clone()], &[&lp], "NotArmed");
    e.fails(&[arm.clone()], &[&lp], "PriceNotNewer");
    let now = e.now();
    e.set_now(now + 60);
    e.price_at(58.0);
    e.ok(&[arm.clone()], &[&lp]);
    let armed: tripwire::Cover = e.fetch(&c1);
    assert_eq!(armed.armed_at, now + 60);
    e.fails(&[arm.clone()], &[&lp], "AlreadyArmed");
    // $55.01 is not a touch.
    e.set_now(now + 600);
    e.price_at(55.01);
    e.fails(&[t.clone()], &[&lp], "NotTouched");
    // A touch not newer than the arming update does not count.
    e.set_price(Px { price: px(54.0), conf: 0, publish: armed.armed_at, feed: feed(), full: true, owner: PYTH_RECEIVER });
    e.fails(&[t.clone()], &[&lp], "OutsideWindow");
    // An attacker cannot redirect the payout.
    e.price_at(55.0);
    let wrong = e.trigger_ix(c1, l_usdc);
    e.fails(&[wrong], &[&lp], "ConstraintAddress");
    // $55.00 touches; anyone can trigger and the owner is paid.
    let mid = e.balance(&u_usdc);
    e.ok(&[t.clone()], &[&lp]);
    assert_eq!(e.balance(&u_usdc), mid + payout);
    let done: tripwire::Cover = e.fetch(&c1);
    assert_eq!((done.status, done.settled_price), (1, px(55.0)));
    let cfg: tripwire::Config = e.fetch(&e.config);
    assert_eq!((cfg.locked, cfg.total_payouts), (0, payout));
    e.set_now(e.now() + 1);
    e.price_at(54.0);
    let t2 = e.trigger_ix(c1, u_usdc);
    e.fails(&[t2], &[&lp], "NotActive");

    // A short buys up cover at $66 that is never touched.
    e.price_at(60.0);
    let b2 = e.buy_ix(&u, 2, 1, px(66.0), 3_600, 200 * USDC, u64::MAX);
    e.ok(&[b2], &[&user]);
    let c2 = e.cover_pda(&u, 2);
    let x = e.expire_ix(c2);
    e.fails(&[x.clone()], &[&lp], "NotExpired");
    // Regression (withdrawal race): while cover is open, underwriters exit at
    // worst-case value, as if every open cover pays.
    let all_shares = e.balance(&l_shares);
    let half = all_shares / 2;
    let (assets, cfg_now): (u64, tripwire::Config) = (e.balance(&e.vault), e.fetch(&e.config));
    let expected_out = ((half as u128) * ((assets - cfg_now.locked) as u128) / (all_shares as u128)) as u64;
    let usdc_before = e.balance(&l_usdc);
    let w_half = e.withdraw_ix(&l, half);
    e.ok(&[w_half], &[&lp]);
    assert_eq!(e.balance(&l_usdc) - usdc_before, expected_out);
    assert!(e.balance(&e.vault) >= cfg_now.locked, "open payouts stay fully backed");
    let w = e.withdraw_ix(&l, all_shares - half);
    let cover2: tripwire::Cover = e.fetch(&c2);
    e.set_now(cover2.expiry + 601);
    e.price_at(70.0);
    let late = e.trigger_ix(c2, u_usdc);
    e.fails(&[late], &[&lp], "TooLate");
    e.ok(&[x], &[&lp]);
    let expired: tripwire::Cover = e.fetch(&c2);
    assert_eq!(expired.status, 2);

    // After settlement the remaining underwriter takes everything left:
    // in total, deposit + premiums - payout.
    e.ok(&[w], &[&lp]);
    assert_eq!(e.balance(&e.vault), 0);
    let cfg: tripwire::Config = e.fetch(&e.config);
    assert_eq!(cfg.cover_count, 2);
    assert_eq!(e.balance(&l_usdc), 1000 * USDC + cfg.total_premiums - payout);
}

#[test]
fn buy_cover_rejects_bad_oracles_terms_and_capacity() {
    let mut e = Env::new();
    e.bootstrap();
    let (user, lp, admin) = (e.user.insecure_clone(), e.lp.insecure_clone(), e.admin.insecure_clone());
    let u = user.pubkey();
    let d = e.deposit_ix(&lp.pubkey(), 1000 * USDC);
    e.ok(&[d], &[&lp]);
    let now = e.now();
    let good = Px { price: px(60.0), conf: px(0.02) as u64, publish: now, feed: feed(), full: true, owner: PYTH_RECEIVER };
    let buy = |e: &Env, dir: u8, barrier: f64, duration: i64, payout: u64, max: u64| e.buy_ix(&u, 9, dir, px(barrier), duration, payout, max);

    // Regression (stale-price arbitrage): prices older than 30s are refused...
    e.set_price(Px { publish: now - 181, ..good });
    let stale = buy(&e, 0, 55.0, 86_400, 100 * USDC, u64::MAX);
    e.fails(&[stale], &[&user], "StalePrice");
    // ...and a buyer cannot price from a different, self-chosen Pyth account.
    let other = Pubkey::new_unique();
    let mut d = e.svm.get_account(&e.price).unwrap();
    e.set_price(Px { ..good });
    d.data = e.svm.get_account(&e.price).unwrap().data;
    e.svm.set_account(other, d).unwrap();
    let mut foreign = buy(&e, 0, 55.0, 86_400, 100 * USDC, u64::MAX);
    assert_eq!(foreign.accounts[3].pubkey, e.price);
    foreign.accounts[3].pubkey = other;
    e.fails(&[foreign], &[&user], "PriceAccountNotPinned");
    e.set_price(Px { publish: now - 181, ..good });
    let b = buy(&e, 0, 55.0, 86_400, 100 * USDC, u64::MAX);
    e.fails(&[b.clone()], &[&user], "StalePrice");
    e.set_price(Px { feed: [7u8; 32], ..good });
    e.fails(&[b.clone()], &[&user], "WrongFeed");
    e.set_price(Px { full: false, ..good });
    e.fails(&[b.clone()], &[&user], "NotFullyVerified");
    e.set_price(Px { owner: Pubkey::new_unique(), ..good });
    e.fails(&[b.clone()], &[&user], "InvalidPriceAccount");

    e.set_price(Px { ..good });
    for (ix, needle) in [
        (buy(&e, 0, 61.0, 86_400, 100 * USDC, u64::MAX), "InvalidBarrier"),
        (buy(&e, 1, 59.0, 86_400, 100 * USDC, u64::MAX), "InvalidBarrier"),
        (buy(&e, 0, 59.99, 86_400, 100 * USDC, u64::MAX), "TooClose"),
        (buy(&e, 1, 60.5, 86_400, 100 * USDC, u64::MAX), "TooClose"),
        (buy(&e, 0, 59.0, 30 * 86_400, 100 * USDC, u64::MAX), "TooLikely"),
        (buy(&e, 0, 55.0, 30, 100 * USDC, u64::MAX), "InvalidExpiry"),
        (buy(&e, 0, 55.0, 31 * 86_400, 100 * USDC, u64::MAX), "InvalidExpiry"),
        (buy(&e, 0, 55.0, 86_400, 100 * USDC, 1), "SlippageExceeded"),
        (buy(&e, 0, 55.0, 86_400, 900 * USDC, u64::MAX), "InsufficientCapacity"),
        (buy(&e, 0, 55.0, 86_400, 20_000 * USDC, u64::MAX), "InvalidAmount"),
    ] {
        e.fails(&[ix], &[&user], needle);
    }
    let ok = buy(&e, 0, 55.0, 86_400, 700 * USDC, u64::MAX);
    e.ok(&[ok], &[&user]);

    // Only the admin can change markets.
    let bad = e.update_market_ix(&u, 9000);
    e.fails(&[bad], &[&user], "ConstraintHasOne");
    let good_update = e.update_market_ix(&admin.pubkey(), 9000);
    e.ok(&[good_update], &[&admin]);
    let m: tripwire::Market = e.fetch(&e.market);
    assert_eq!(m.vol_bps, 9000);
}

#[test]
fn admin_mint_is_admin_only_and_devnet_only() {
    let mut e = Env::new();
    e.bootstrap();
    let (user, admin) = (e.user.insecure_clone(), e.admin.insecure_clone());
    let dest = e.ata(&user.pubkey(), &e.usdc);
    let mint_ix = |e: &Env, signer: &Pubkey, amount: u64| Instruction {
        program_id: tripwire::ID,
        accounts: acc::AdminMint { admin: *signer, config: e.config, usdc_mint: e.usdc, destination: dest, token_program: spl_token::ID }
            .to_account_metas(None),
        data: ix::AdminMint { amount }.data(),
    };
    let bad = mint_ix(&e, &user.pubkey(), 5 * USDC);
    e.fails(&[bad], &[&user], "ConstraintHasOne");
    let before = e.balance(&dest);
    let good = mint_ix(&e, &admin.pubkey(), 5 * USDC);
    e.ok(&[good], &[&admin]);
    assert_eq!(e.balance(&dest), before + 5 * USDC);
    // With the faucet disabled (mainnet posture) the admin cannot mint either.
    let off = Instruction {
        program_id: tripwire::ID,
        accounts: acc::AdminOnly { admin: admin.pubkey(), config: e.config }.to_account_metas(None),
        data: ix::UpdateConfig {
            params: ConfigParams { max_utilization_bps: 8000, spread_bps: 1000, min_premium_bps: 25, faucet_enabled: false },
        }
        .data(),
    };
    e.ok(&[off], &[&admin]);
    let again = mint_ix(&e, &admin.pubkey(), 6 * USDC);
    e.fails(&[again], &[&admin], "FaucetDisabled");
}

/// Regression for the stale-price arbitrage: the market crashes through the
/// barrier before the oracle updates; a buyer prices cover off the stale
/// pre-crash update. The next update shows the touch already happened, so the
/// cover is voided with a refund instead of paying out.
#[test]
fn stale_price_purchase_is_voided_not_paid() {
    let mut e = Env::new();
    e.bootstrap();
    let (user, lp) = (e.user.insecure_clone(), e.lp.insecure_clone());
    let (u, l) = (user.pubkey(), lp.pubkey());
    let u_usdc = e.ata(&u, &e.usdc);
    let d = e.deposit_ix(&l, 1000 * USDC);
    e.ok(&[d], &[&lp]);
    let now = e.now();
    // Oracle still shows $60 from 100s ago; the real market is already at $54.
    e.set_price(Px { price: px(60.0), conf: px(0.02) as u64, publish: now - 100, feed: feed(), full: true, owner: PYTH_RECEIVER });
    let before = e.balance(&u_usdc);
    let b = e.buy_ix(&u, 7, 0, px(55.0), 3_600, 300 * USDC, u64::MAX);
    e.ok(&[b], &[&user]);
    let c = e.cover_pda(&u, 7);
    let bought: tripwire::Cover = e.fetch(&c);
    assert!(bought.premium > 0);
    // The next update reveals the crash.
    e.set_now(now + 5);
    e.price_at(54.0);
    let t = e.trigger_ix(c, u_usdc);
    e.fails(&[t.clone()], &[&lp], "NotArmed");
    // Regression: arming through a self-posted (foreign) Pyth account holding
    // an older, pre-crash update is refused; arming must use the pinned feed.
    let foreign = Pubkey::new_unique();
    let mut acct = e.svm.get_account(&e.price).unwrap();
    let saved = acct.data.clone();
    e.set_price(Px { price: px(60.0), conf: 0, publish: now + 1, feed: feed(), full: true, owner: PYTH_RECEIVER });
    acct.data = e.svm.get_account(&e.price).unwrap().data;
    e.svm.set_account(foreign, acct.clone()).unwrap();
    acct.data = saved;
    e.svm.set_account(e.price, acct).unwrap();
    let mut sneaky = e.arm_ix(c, u_usdc);
    sneaky.accounts[3].pubkey = foreign;
    e.fails(&[sneaky], &[&user], "PriceAccountNotPinned");
    let arm = e.arm_ix(c, u_usdc);
    e.ok(&[arm], &[&lp]);
    let voided: tripwire::Cover = e.fetch(&c);
    assert_eq!(voided.status, 3, "voided");
    assert_eq!(e.balance(&u_usdc), before, "premium refunded, no payout");
    let cfg: tripwire::Config = e.fetch(&e.config);
    assert_eq!((cfg.locked, cfg.total_premiums, cfg.total_payouts), (0, 0, 0));
    e.fails(&[t], &[&lp], "NotActive");
}

#[test]
fn pacifica_attested_settlement_checks_authority_event_and_replay() {
    let mut e = Env::new();
    e.bootstrap();
    let (admin, user, lp) = (e.admin.insecure_clone(), e.user.insecure_clone(), e.lp.insecure_clone());
    let attestor = Keypair::new();
    let stranger = Keypair::new();
    e.svm.airdrop(&attestor.pubkey(), 2_000_000_000).unwrap();
    e.svm.airdrop(&stranger.pubkey(), 2_000_000_000).unwrap();
    let deposit = e.deposit_ix(&lp.pubkey(), 1000 * USDC);
    e.ok(&[deposit], &[&lp]);
    e.price_at(60.0);
    let init = e.initialize_pacifica_attestor_ix(&admin.pubkey(), attestor.pubkey(), 500);
    e.ok(&[init], &[&admin]);

    let owner = user.pubkey();
    let user_usdc = e.ata(&owner, &e.usdc);
    let payout = 100 * USDC;
    let expiry = e.now() + 3_600;
    let buy = e.buy_pacifica_ix(&owner, 1, 0, expiry, payout);
    e.ok(&[buy], &[&user]);
    let cover_key = e.pacifica_cover_pda(&owner, 1);
    let cover: tripwire::PacificaCover = e.fetch(&cover_key);
    assert_eq!(cover.pacifica_account, owner);
    assert_eq!(cover.status, 0);
    assert_eq!(cover.premium, (payout * 500 + 239_999) / 240_000);
    let event_id = 42;
    let event_time = e.now() + 60;
    e.set_now(event_time);

    // The signer is pinned by the on-chain configuration.
    let unauthorized = e.settle_pacifica_ix(&stranger.pubkey(), &owner, 1, event_id, event_time, 0, 0);
    e.fails(&[unauthorized], &[&stranger], "UnauthorizedAttestor");
    // Only recognized liquidation causes and the position's closing side count.
    let bad_cause = e.settle_pacifica_ix(&attestor.pubkey(), &owner, 1, event_id, event_time, 2, 0);
    e.fails(&[bad_cause], &[&attestor], "InvalidEvent");
    let wrong_side = e.settle_pacifica_ix(&attestor.pubkey(), &owner, 1, event_id, event_time, 0, 1);
    e.fails(&[wrong_side], &[&attestor], "InvalidEvent");
    let outside_window = e.settle_pacifica_ix(&attestor.pubkey(), &owner, 1, event_id, expiry + 1, 0, 0);
    e.fails(&[outside_window], &[&attestor], "OutsideWindow");

    let balance_before = e.balance(&user_usdc);
    let settle = e.settle_pacifica_ix(&attestor.pubkey(), &owner, 1, event_id, event_time, 1, 0);
    e.ok(&[settle], &[&attestor]);
    assert_eq!(e.balance(&user_usdc), balance_before + payout);
    let settled: tripwire::PacificaCover = e.fetch(&cover_key);
    assert_eq!((settled.status, settled.event_id, settled.settled_time), (1, event_id, event_time));
    let used: tripwire::UsedPacificaEvent = e.fetch(&e.pacifica_event_pda(&owner, event_id));
    assert_eq!((used.owner, used.event_id), (owner, event_id));

    // A second policy for the same Pacifica account cannot reuse the event.
    let buy_again = e.buy_pacifica_ix(&owner, 2, 0, e.now() + 3_600, payout);
    e.ok(&[buy_again], &[&user]);
    let replay = e.settle_pacifica_ix(&attestor.pubkey(), &owner, 2, event_id, event_time, 1, 0);
    assert!(e.send(&[replay], &[&attestor]).is_err(), "event replay must fail");
}
