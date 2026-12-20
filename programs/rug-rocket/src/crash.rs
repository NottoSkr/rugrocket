/// Shared crash-point math. The TypeScript client mirrors this exactly so the
/// VRF proof drawer can recompute the multiplier from the revealed bytes.

pub const HOUSE_EDGE_PERCENT: u64 = 1;
pub const INSTANT_RUG_MODULUS: u64 = 33;
pub const MAX_CRASH_BPS: u32 = 1_000_000; // 10_000.00x
pub const MAX_PERSONAL_BPS: u32 = 1_999_900; // boost cap: 1 + (10000 - 1) * 2
const CHART_STEP_MICROS: u128 = 1_006_018;
const CHART_SCALE: u128 = 1_000_000;
const MAX_CHART_STEPS: u64 = 2_000;

/// Bind a VRF draw to this round without publishing the crash point.
pub fn crash_commitment(randomness: &[u8; 32], round_id: u64, salt: &[u8; 32]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        randomness.as_ref(),
        &round_id.to_le_bytes(),
        salt.as_ref(),
    ])
    .to_bytes()
}

/// Derive a crash multiplier in basis points (100 = 1.00x) from 32 VRF bytes.
pub fn crash_point_bps(randomness: &[u8; 32]) -> u32 {
    let mut head = [0u8; 8];
    head.copy_from_slice(&randomness[0..8]);
    let sample = u64::from_le_bytes(head);

    // About 3% of rounds insta-rug at 1.00x, matching classic crash curves.
    if sample % INSTANT_RUG_MODULUS == 0 {
        return 100;
    }

    let r = (sample >> 32) as u64;
    let numerator = (1u64 << 32) * (100 - HOUSE_EDGE_PERCENT);
    let raw = numerator / (r + 1);
    let capped = raw.max(100).min(MAX_CRASH_BPS as u64);
    capped as u32
}

/// Chart multiplier in bps after `elapsed_ms` of flight.
/// Integer stand-in for exp(0.12 * t): each 50ms step multiplies by ~1.006018.
/// The running value stays in u128 and stops at MAX_CRASH_BPS so a long flight
/// cannot wrap or truncate when the result is narrowed.
pub fn chart_multiplier_bps(elapsed_ms: u64) -> u32 {
    let steps = (elapsed_ms / 50).min(MAX_CHART_STEPS);
    let mut value: u128 = 1_000_000; // 1.000000x in micros
    let cap_micros = (MAX_CRASH_BPS as u128).saturating_mul(10_000);
    let mut i = 0;
    while i < steps {
        let Some(grown) = value.checked_mul(CHART_STEP_MICROS) else {
            return MAX_CRASH_BPS;
        };
        value = grown / CHART_SCALE;
        if value >= cap_micros {
            return MAX_CRASH_BPS;
        }
        i += 1;
    }
    if elapsed_ms / 50 > MAX_CHART_STEPS {
        return MAX_CRASH_BPS;
    }
    let bps = value / 10_000;
    if bps >= MAX_CRASH_BPS as u128 {
        MAX_CRASH_BPS
    } else {
        (bps as u32).max(100)
    }
}

/// Boost doubles the climb above 1.00x.
pub fn personal_multiplier_bps(chart_bps: u32, boosted: bool) -> u32 {
    let chart = chart_bps.min(MAX_CRASH_BPS).max(100);
    if !boosted {
        return chart;
    }
    let climbed = chart.saturating_sub(100);
    let doubled = climbed.saturating_mul(2);
    100u32.saturating_add(doubled).min(MAX_PERSONAL_BPS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commitment_changes_when_the_draw_or_round_changes() {
        let randomness = [7u8; 32];
        let salt = [9u8; 32];
        let first = crash_commitment(&randomness, 4, &salt);
        assert_eq!(first, crash_commitment(&randomness, 4, &salt));
        assert_ne!(first, crash_commitment(&randomness, 5, &salt));
        let mut other = randomness;
        other[0] = 8;
        assert_ne!(first, crash_commitment(&other, 4, &salt));
    }

    #[test]
    fn instant_rug_when_sample_divisible_by_33() {
        let mut bytes = [0u8; 32];
        bytes[0] = 33;
        assert_eq!(crash_point_bps(&bytes), 100);
    }

    #[test]
    fn crash_is_never_below_one() {
        for seed in 0u8..=40 {
            let mut bytes = [seed; 32];
            bytes[0] = seed.wrapping_mul(17).wrapping_add(3);
            assert!(crash_point_bps(&bytes) >= 100);
        }
    }

    #[test]
    fn late_cashout_does_not_survive_the_revealed_crash() {
        assert!(crate::cashout_survives_crash(true, 199, 10, 200, 11));
        assert!(!crate::cashout_survives_crash(true, 200, 10, 200, 11));
        assert!(!crate::cashout_survives_crash(true, 199, 11, 200, 11));
        assert!(!crate::cashout_survives_crash(false, 150, 10, 200, 11));
    }

    #[test]
    fn boost_doubles_climb_above_one() {
        assert_eq!(personal_multiplier_bps(200, false), 200);
        assert_eq!(personal_multiplier_bps(200, true), 300);
    }

    #[test]
    fn chart_starts_at_one_and_climbs() {
        assert_eq!(chart_multiplier_bps(0), 100);
        assert!(chart_multiplier_bps(6_000) > 180);
    }

    #[test]
    fn chart_caps_instead_of_truncating_on_long_flights() {
        let early = chart_multiplier_bps(6_000);
        assert!(early > 180 && early < MAX_CRASH_BPS);
        assert_eq!(chart_multiplier_bps(146_000), MAX_CRASH_BPS);
        assert_eq!(chart_multiplier_bps(200_000), MAX_CRASH_BPS);
        assert_eq!(chart_multiplier_bps(u64::MAX), MAX_CRASH_BPS);
        assert_eq!(personal_multiplier_bps(MAX_CRASH_BPS, true), MAX_PERSONAL_BPS);
        assert!(personal_multiplier_bps(u32::MAX, true) <= MAX_PERSONAL_BPS);
    }
}
