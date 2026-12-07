import React from "react";

/** Exitweft woven mark, retained as Wickback's shared product identity. */
export function Mark({ size = 28, className = "" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" className={className} aria-hidden="true">
      <path fill="var(--color-wire)" d="M4 6h5v28H4zm10 0h5v11h-5zm0 17h5v11h-5zm10 0h5v11h-5zm0-17h5v7h-5z" />
      <path fill="var(--color-wire)" d="M26 17h6v-5l8 8-8 8v-5h-6z" />
      <path fill="#101719" d="M0 19h18v3H0z" />
    </svg>
  );
}
