/// Pure PvP survivor-split math. Payouts are floored so the round can never
/// distribute more than its own distributable pot.

pub const PROTOCOL_FEE_BPS: u64 = 200;
pub const LOBBY_CAPACITY: u16 = 100;

pub fn survivor_weight(amount: u64, cashout_bps: u32) -> Option<u128> {
    (amount as u128).checked_mul(cashout_bps as u128)
}

pub fn round_pot(total_pot: u64, carryover: u64) -> Option<u64> {
    total_pot.checked_add(carryover)
}

/// Returns `(distributable, fee)`. A zero-survivor round takes no fee.
pub fn distributable_pot(pot: u64, survivor_count: u16) -> Option<(u64, u64)> {
    if survivor_count == 0 {
        return Some((0, 0));
    }
    let fee = pot.checked_mul(PROTOCOL_FEE_BPS)?.checked_div(10_000)?;
    let distributable = pot.checked_sub(fee)?;
    Some((distributable, fee))
}

/// Lamports `finalize_round` may release: `pot - rollover_out - committed_payouts`.
/// The result must equal protocol fee plus rounding dust, and only after those
/// survivor payouts are already included in `committed_payouts`.
pub fn finalize_release(
    pot: u64,
    rollover_out: u64,
    committed_payouts: u64,
    fee: u64,
    distributable: u64,
) -> Option<u64> {
    let after_rollover = pot.checked_sub(rollover_out)?;
    let releasable = after_rollover.checked_sub(committed_payouts)?;
    let dust = distributable.checked_sub(committed_payouts)?;
    let fee_and_dust = fee.checked_add(dust)?;
    if releasable != fee_and_dust {
        return None;
    }
    Some(releasable)
}

pub fn survivor_payout(distributable: u64, weight: u128, total_weight: u128) -> Option<u64> {
    if total_weight == 0 || weight == 0 {
        return Some(0);
    }
    if weight >= total_weight {
        return Some(distributable);
    }
    let paid = mul_div_floor(distributable as u128, weight, total_weight)?;
    u64::try_from(paid).ok()
}

/// Floor(`a * b / den`) without wrapping a 256-bit intermediate product.
fn mul_div_floor(a: u128, b: u128, den: u128) -> Option<u128> {
    if den == 0 {
        return None;
    }
    if let Some(product) = a.checked_mul(b) {
        return Some(product / den);
    }
    let (hi, lo) = widening_mul(a, b);
    div_u256_by_u128(hi, lo, den)
}

fn widening_mul(a: u128, b: u128) -> (u128, u128) {
    let mask = u64::MAX as u128;
    let a0 = a & mask;
    let a1 = a >> 64;
    let b0 = b & mask;
    let b1 = b >> 64;
    let p00 = a0 * b0;
    let p01 = a0 * b1;
    let p10 = a1 * b0;
    let p11 = a1 * b1;
    let mid = (p00 >> 64) + (p01 & mask) + (p10 & mask);
    let lo = (p00 & mask) | (mid << 64);
    let hi = p11 + (p01 >> 64) + (p10 >> 64) + (mid >> 64);
    (hi, lo)
}

fn div_u256_by_u128(hi: u128, lo: u128, den: u128) -> Option<u128> {
    if hi >= den {
        return None;
    }
    let mut rem = hi;
    let mut quot = 0u128;
    for i in (0..128).rev() {
        let bit = (lo >> i) & 1;
        let carry = rem >> 127;
        rem = (rem << 1) | bit;
        quot <<= 1;
        if carry == 1 || rem >= den {
            rem = rem.wrapping_sub(den);
            quot |= 1;
        }
    }
    Some(quot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighted_split_uses_locked_cashout_weights() {
        let first = survivor_weight(100, 200).unwrap();
        let second = survivor_weight(100, 400).unwrap();
        let (distributable, fee) = distributable_pot(400, 2).unwrap();
        assert_eq!(fee, 8);
        assert_eq!(distributable, 392);
        let payout_a = survivor_payout(distributable, first, first + second).unwrap();
        let payout_b = survivor_payout(distributable, second, first + second).unwrap();
        assert_eq!(payout_a, 130);
        assert_eq!(payout_b, 261);
        assert!(payout_a + payout_b <= distributable);
    }

    #[test]
    fn zero_survivors_take_no_fee() {
        let (distributable, fee) = distributable_pot(350, 0).unwrap();
        assert_eq!(distributable, 0);
        assert_eq!(fee, 0);
        assert_eq!(round_pot(200, 150).unwrap(), 350);
    }

    #[test]
    fn one_survivor_takes_the_distributable_pot() {
        let weight = survivor_weight(25, 320).unwrap();
        let (distributable, fee) = distributable_pot(250, 1).unwrap();
        assert_eq!(fee, 5);
        assert_eq!(survivor_payout(distributable, weight, weight).unwrap(), distributable);
    }

    #[test]
    fn finalize_releases_only_fee_and_dust() {
        let (distributable, fee) = distributable_pot(400, 2).unwrap();
        let committed = 130 + 261;
        assert_eq!(
            finalize_release(400, 0, committed, fee, distributable).unwrap(),
            fee + (distributable - committed)
        );
        assert_eq!(finalize_release(350, 350, 0, 0, 0).unwrap(), 0);
        assert!(finalize_release(400, 0, committed, 0, distributable).is_none());
    }

    #[test]
    fn payout_stays_within_checked_bounds() {
        let (distributable, _) = distributable_pot(100, 3).unwrap();
        let payout = survivor_payout(distributable, 1, 3).unwrap();
        assert_eq!(distributable, 98);
        assert!(payout <= distributable);
        assert_eq!(
            survivor_payout(distributable, u128::MAX, u128::MAX).unwrap(),
            distributable
        );
        let huge = survivor_payout(u64::MAX, u128::MAX / 3, u128::MAX).unwrap();
        assert!(huge <= u64::MAX);
        assert_eq!(huge, u64::MAX / 3);
    }
}
