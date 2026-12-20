/// Shared crash-point math. The TypeScript client mirrors this exactly so the
/// VRF proof drawer can recompute the multiplier from the revealed bytes.

pub const HOUSE_EDGE_PERCENT: u64 = 1;
pub const INSTANT_RUG_MODULUS: u64 = 33;
pub const MAX_CRASH_BPS: u32 = 1_000_000; // 10_000.00x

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
pub fn chart_multiplier_bps(elapsed_ms: u64) -> u32 {
    let steps = (elapsed_ms / 50).min(4_000);
    let mut value: u128 = 1_000_000; // 1.000000x in micros
    let mut i = 0;
    while i < steps {
        value = value.saturating_mul(1_006_018) / 1_000_000;
        i += 1;
    }
    let bps = (value / 10_000) as u32;
    bps.max(100)
}

/// Boost doubles the climb above 1.00x.
pub fn personal_multiplier_bps(chart_bps: u32, boosted: bool) -> u32 {
    if !boosted {
        return chart_bps;
    }
    100u32.saturating_add(chart_bps.saturating_sub(100).saturating_mul(2))
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn boost_doubles_climb_above_one() {
        assert_eq!(personal_multiplier_bps(200, false), 200);
        assert_eq!(personal_multiplier_bps(200, true), 300);
    }

    #[test]
    fn chart_starts_at_one_and_climbs() {
        assert_eq!(chart_multiplier_bps(0), 100);
        assert!(chart_multiplier_bps(6_000) > 180);
    }
}
