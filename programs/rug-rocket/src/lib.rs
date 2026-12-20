use anchor_lang::prelude::*;
use anchor_lang::system_program;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral, vrf, vrf_callback};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::deprecated::v0::{
    commit_accounts, commit_and_undelegate_accounts,
};
use ephemeral_rollups_sdk::vrf::{
    self,
    consts::program_identity_pubkey,
    instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
    types::SerializableAccountMeta,
};

mod crash;
mod payout;

use crash::{chart_multiplier_bps, crash_commitment, crash_point_bps, personal_multiplier_bps};
use payout::{
    distributable_pot, finalize_release, round_pot, survivor_payout, survivor_weight, LOBBY_CAPACITY,
};

declare_id!("7eBPkKSGuG5zrUA4PpHkHbpopKGzD7Lhbg4yq6yjA9te");

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";
pub const ROUND_SEED: &[u8] = b"round";
pub const BET_SEED: &[u8] = b"bet";

pub const STATUS_BETTING: u8 = 0;
pub const STATUS_FLYING: u8 = 1;
pub const STATUS_CRASHED: u8 = 2;
pub const STATUS_SETTLED: u8 = 3;

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);
/// Seconds after the betting deadline before a stalled round can refund escrow.
pub const VRF_TIMEOUT_SECS: i64 = 90;
/// Seconds after flight start before an uncrashed round can refund escrow.
pub const FLIGHT_TIMEOUT_SECS: i64 = 240;

#[ephemeral]
#[program]
pub mod rug_rocket {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        require!(
            ctx.accounts.program_data.upgrade_authority_address == Some(ctx.accounts.authority.key()),
            RugError::Unauthorized
        );
        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.next_round_id = 1;
        config.locked_lamports = 0;
        config.carryover_lamports = 0;
        config.bump = ctx.bumps.config;
        config.vault_bump = ctx.bumps.vault;
        Ok(())
    }

    /// Open the next round PDA. Crash bytes stay empty until VRF fulfills.
    pub fn open_round(ctx: Context<OpenRound>, caller_seed: [u8; 32]) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require_keys_eq!(
            ctx.accounts.authority.key(),
            config.authority,
            RugError::Unauthorized
        );

        let round = &mut ctx.accounts.round;
        round.round_id = config.next_round_id;
        round.status = STATUS_BETTING;
        round.crash_point_bps = 0;
        round.vrf_randomness = [0u8; 32];
        round.caller_seed = caller_seed;
        round.crash_salt = caller_seed;
        round.crash_commitment = [0u8; 32];
        round.vrf_fulfilled = false;
        round.betting_ends_at = Clock::get()?.unix_timestamp + 6;
        round.flight_started_at = 0;
        round.crashed_at_ts = 0;
        round.total_pot = 0;
        round.escrow_lamports = 0;
        round.carryover_lamports = config.carryover_lamports;
        round.survivor_weight = 0;
        round.survivor_count = 0;
        round.settled_survivors = 0;
        round.player_count = 0;
        round.distributable_lamports = 0;
        round.paid_lamports = 0;
        round.fee_lamports = 0;
        round.rollover_out = 0;
        round.pot_lamports = 0;
        round.pot_closed = false;
        round.finalized = false;
        round.bump = ctx.bumps.round;
        round.authority = config.authority;
        config.carryover_lamports = 0;
        config.next_round_id = config.next_round_id.saturating_add(1);
        msg!("round {} opened", round.round_id);
        Ok(())
    }

    /// Request MagicBlock VRF randomness for this round's crash point.
    pub fn request_randomness(ctx: Context<RequestRandomness>) -> Result<()> {
        require!(
            ctx.accounts.round.status == STATUS_BETTING,
            RugError::BadRoundStatus
        );
        require!(!ctx.accounts.round.vrf_fulfilled, RugError::VrfAlreadyFulfilled);

        let round_key = ctx.accounts.round.key();
        let seed = ctx.accounts.round.caller_seed;
        let params = RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: ID,
            callback_discriminator: instruction::CallbackCrash::DISCRIMINATOR.to_vec(),
            caller_seed: seed,
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: round_key,
                is_signer: false,
                is_writable: true,
            }]),
            callback_args: None,
            ..Default::default()
        };
        let ix = create_request_randomness_ix_const(params, PROGRAM_IDENTITY);
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        msg!("vrf requested for round {}", ctx.accounts.round.round_id);
        Ok(())
    }

    /// VRF callback. Only the scoped MagicBlock identity can land this.
    pub fn callback_crash(ctx: Context<CallbackCrash>, randomness: [u8; 32]) -> Result<()> {
        let round = &mut ctx.accounts.round;
        require!(!round.vrf_fulfilled, RugError::VrfAlreadyFulfilled);
        // Keep the crash point and raw draw off the public round until crash_round reveals them.
        round.crash_commitment = crash_commitment(&randomness, round.round_id, &round.crash_salt);
        round.crash_point_bps = 0;
        round.vrf_randomness = [0u8; 32];
        round.vrf_fulfilled = true;
        msg!("round {} crash committed", round.round_id);
        Ok(())
    }

    /// Create the PlayerBet PDA on the base layer so it can be delegated.
    pub fn prepare_bet(ctx: Context<PrepareBet>) -> Result<()> {
        let bet = &mut ctx.accounts.player_bet;
        bet.player = ctx.accounts.player.key();
        bet.round = ctx.accounts.round.key();
        bet.round_id = ctx.accounts.round.round_id;
        bet.amount = 0;
        bet.escrowed = 0;
        bet.joined = false;
        bet.boost = false;
        bet.cashed_out = false;
        bet.rugged = false;
        bet.cashout_bps = 0;
        bet.cashout_ts = 0;
        bet.payout = 0;
        bet.weight = 0;
        bet.settled = false;
        bet.bump = ctx.bumps.player_bet;
        Ok(())
    }

    /// Escrow SOL into the vault. Runs on the base layer before delegation.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, RugError::InvalidAmount);
        require!(!ctx.accounts.player_bet.settled, RugError::AlreadyResolved);
        require!(
            ctx.accounts.round.status == STATUS_BETTING,
            RugError::BadRoundStatus
        );

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                system_program::Transfer {
                    from: ctx.accounts.player.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            amount,
        )?;

        let bet = &mut ctx.accounts.player_bet;
        bet.escrowed = bet
            .escrowed
            .checked_add(amount)
            .ok_or(RugError::InvalidAmount)?;
        let round = &mut ctx.accounts.round;
        round.escrow_lamports = round
            .escrow_lamports
            .checked_add(amount)
            .ok_or(RugError::InvalidAmount)?;
        let config = &mut ctx.accounts.config;
        config.locked_lamports = config
            .locked_lamports
            .checked_add(amount)
            .ok_or(RugError::InvalidAmount)?;
        Ok(())
    }

    /// Lock the escrow into the live round. Intended for the Ephemeral Rollup
    /// after the Round and PlayerBet PDAs are delegated.
    pub fn join_round(ctx: Context<JoinRound>, amount: u64) -> Result<()> {
        let round = &mut ctx.accounts.round;
        require!(round.status == STATUS_BETTING, RugError::BadRoundStatus);
        require!(round.vrf_fulfilled, RugError::VrfPending);
        require!(amount > 0, RugError::InvalidAmount);

        let bet = &mut ctx.accounts.player_bet;
        require_keys_eq!(bet.player, ctx.accounts.player.key(), RugError::Unauthorized);
        require!(!bet.settled, RugError::AlreadyResolved);
        require!(!bet.joined, RugError::AlreadyJoined);
        require!(bet.escrowed >= amount, RugError::InsufficientEscrow);
        require!(round.player_count < LOBBY_CAPACITY, RugError::LobbyFull);

        bet.amount = amount;
        bet.joined = true;
        bet.boost = false;
        bet.cashed_out = false;
        bet.rugged = false;
        bet.cashout_bps = 0;
        bet.cashout_ts = 0;
        bet.weight = 0;
        round.total_pot = round
            .total_pot
            .checked_add(amount)
            .ok_or(RugError::InvalidAmount)?;
        round.player_count = round.player_count.saturating_add(1);
        msg!(
            "join_round player={} amount={} round={}",
            bet.player,
            amount,
            round.round_id
        );
        Ok(())
    }

    /// Mid-flight 2x BOOST. Doubles personal climb. Blowout heat is independent of the crash point.
    pub fn toggle_boost(ctx: Context<ToggleBoost>) -> Result<()> {
        let round = &ctx.accounts.round;
        require!(round.status == STATUS_FLYING, RugError::BadRoundStatus);

        let bet = &mut ctx.accounts.player_bet;
        require!(bet.joined, RugError::NotJoined);
        require!(!bet.cashed_out && !bet.rugged, RugError::AlreadyResolved);
        bet.boost = !bet.boost;
        msg!("toggle_boost player={} boost={}", bet.player, bet.boost);
        Ok(())
    }

    pub fn start_flight(ctx: Context<StartFlight>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.config.authority,
            RugError::Unauthorized
        );
        let round = &mut ctx.accounts.round;
        require!(round.status == STATUS_BETTING, RugError::BadRoundStatus);
        require!(round.vrf_fulfilled, RugError::VrfPending);
        round.status = STATUS_FLYING;
        round.flight_started_at = Clock::get()?.unix_timestamp;
        Ok(())
    }

    /// Cash out at the current personal multiplier. Runs on the ER.
    pub fn cash_out(ctx: Context<CashOut>) -> Result<()> {
        let round = &ctx.accounts.round;
        require!(round.status == STATUS_FLYING, RugError::BadRoundStatus);
        require!(round.vrf_fulfilled, RugError::VrfPending);

        let now = Clock::get()?.unix_timestamp;
        let elapsed_ms = now
            .saturating_sub(round.flight_started_at)
            .max(0) as u64
            * 1000;
        let chart = chart_multiplier_bps(elapsed_ms);
        // The crash point stays hidden until crash_round reveals it.
        if round.crash_point_bps > 0 {
            require!(chart < round.crash_point_bps, RugError::AlreadyCrashed);
        }

        let bet = &mut ctx.accounts.player_bet;
        require!(bet.joined, RugError::NotJoined);
        require!(!bet.cashed_out && !bet.rugged, RugError::AlreadyResolved);

        let personal = personal_multiplier_bps(chart, bet.boost);
        // crash_point_bps stays 0 until crash_round, so a late cash-out can still
        // land here. settle_payout and crash_round reject it once the crash is revealed.
        if round.crash_point_bps > 0 && personal >= round.crash_point_bps {
            bet.rugged = true;
            return err!(RugError::PersonalBlowout);
        }

        bet.cashed_out = true;
        bet.cashout_bps = personal;
        bet.cashout_ts = now;
        bet.payout = 0;
        let weight = survivor_weight(bet.amount, personal).ok_or(RugError::InvalidAmount)?;
        bet.weight = weight;
        let round = &mut ctx.accounts.round;
        round.survivor_weight = round
            .survivor_weight
            .checked_add(weight)
            .ok_or(RugError::InvalidAmount)?;
        round.survivor_count = round
            .survivor_count
            .checked_add(1)
            .ok_or(RugError::InvalidAmount)?;
        msg!(
            "cash_out player={} mult_bps={} weight={}",
            bet.player,
            personal,
            weight
        );
        Ok(())
    }

    /// Close the round pot after the crash. Survivors split 98% of this round's
    /// pot. If nobody survived, the whole pot rolls into the next round.
    pub fn close_round_pot(ctx: Context<CloseRoundPot>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.config.authority,
            RugError::Unauthorized
        );
        let round = &mut ctx.accounts.round;
        require!(
            round.status == STATUS_CRASHED || round.status == STATUS_SETTLED,
            RugError::BadRoundStatus
        );
        require!(!round.pot_closed, RugError::AlreadyResolved);

        let pot = round_pot(round.total_pot, round.carryover_lamports).ok_or(RugError::InvalidAmount)?;
        round.pot_lamports = pot;
        if round.survivor_count == 0 || round.survivor_weight == 0 {
            reclassify_round_to_jackpot(&mut ctx.accounts.config, round, pot)?;
            round.distributable_lamports = 0;
            round.fee_lamports = 0;
            round.rollover_out = pot;
        } else {
            let (distributable, fee) =
                distributable_pot(pot, round.survivor_count).ok_or(RugError::InvalidAmount)?;
            round.distributable_lamports = distributable;
            round.fee_lamports = fee;
            round.rollover_out = 0;
        }
        round.pot_closed = true;
        round.status = STATUS_SETTLED;
        msg!(
            "close_round_pot round={} survivors={} distributable={}",
            round.round_id,
            round.survivor_count,
            round.distributable_lamports
        );
        Ok(())
    }

    /// Release leftover fee and dust after every survivor has settled.
    pub fn finalize_round(ctx: Context<CloseRoundPot>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.config.authority,
            RugError::Unauthorized
        );
        let round = &mut ctx.accounts.round;
        require!(round.pot_closed, RugError::BadRoundStatus);
        require!(!round.finalized, RugError::AlreadyResolved);
        require!(
            round.settled_survivors == round.survivor_count,
            RugError::BadRoundStatus
        );
        // pot - rollover_out - committed survivor payouts, and only after every
        // survivor payout is settled. This cannot include unpaid player funds
        // or the rollover jackpot.
        let releasable = finalize_release(
            round.pot_lamports,
            round.rollover_out,
            round.paid_lamports,
            round.fee_lamports,
            round.distributable_lamports,
        )
        .ok_or(RugError::InvalidAmount)?;
        require!(
            round_reserved(round)? >= releasable,
            RugError::RoundInsolvent
        );
        if releasable > 0 {
            release_round_funds(&mut ctx.accounts.config, round, releasable)?;
        }
        round.finalized = true;
        Ok(())
    }

    /// Mark the round crashed and flag anyone still onboard as rugged.
    pub fn crash_round(ctx: Context<CrashRound>, randomness: [u8; 32]) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.config.authority,
            RugError::Unauthorized
        );
        let chart = {
            let round = &mut ctx.accounts.round;
            require!(round.status == STATUS_FLYING, RugError::BadRoundStatus);
            require!(round.vrf_fulfilled, RugError::VrfPending);
            let expected = crash_commitment(&randomness, round.round_id, &round.crash_salt);
            require!(expected == round.crash_commitment, RugError::BadCrashReveal);
            let revealed = crash_point_bps(&randomness);
            round.crash_point_bps = revealed;
            round.vrf_randomness = randomness;

            let now = Clock::get()?.unix_timestamp;
            round.crashed_at_ts = now;
            let elapsed_ms = now
                .saturating_sub(round.flight_started_at)
                .max(0) as u64
                * 1000;
            let chart = chart_multiplier_bps(elapsed_ms);
            require!(chart >= round.crash_point_bps, RugError::CrashTooEarly);
            chart
        };

        let round_key = ctx.accounts.round.key();
        reclassify_bet_after_crash(&mut ctx.accounts.round, &mut ctx.accounts.player_bet, chart)?;
        for account in ctx.remaining_accounts.iter() {
            if account.key() == ctx.accounts.player_bet.key() {
                continue;
            }
            require_keys_eq!(*account.owner, crate::ID, RugError::Unauthorized);
            require!(account.is_writable, RugError::Unauthorized);
            let mut data = account.try_borrow_mut_data()?;
            let mut bet = PlayerBet::try_deserialize(&mut &data[..])?;
            require_keys_eq!(bet.round, round_key, RugError::Unauthorized);
            reclassify_loaded_bet(&mut ctx.accounts.round, &mut bet, chart)?;
            bet.try_serialize(&mut &mut data[..])?;
        }

        let round = &mut ctx.accounts.round;
        round.status = STATUS_CRASHED;
        msg!("DEV DUMPED round {} at {} bps", round.round_id, round.crash_point_bps);
        Ok(())
    }

    /// Pay a cashed-out player from the vault after undelegation.
    pub fn settle_payout(ctx: Context<SettlePayout>) -> Result<()> {
        let round = &ctx.accounts.round;
        require!(
            round.status == STATUS_CRASHED || round.status == STATUS_SETTLED,
            RugError::BadRoundStatus
        );

        let bet = &mut ctx.accounts.player_bet;
        require!(!bet.settled, RugError::AlreadyResolved);
        require_keys_eq!(bet.player, ctx.accounts.player.key(), RugError::Unauthorized);

        require!(ctx.accounts.round.pot_closed, RugError::BadRoundStatus);
        let counted_survivor = bet.cashed_out;
        let survived = cashout_survives_crash(
            bet.cashed_out,
            bet.cashout_bps,
            bet.cashout_ts,
            ctx.accounts.round.crash_point_bps,
            ctx.accounts.round.crashed_at_ts,
        );
        if bet.cashed_out && !survived {
            bet.cashed_out = false;
            bet.rugged = true;
            bet.weight = 0;
            bet.payout = 0;
        }
        let payout = if survived {
            survivor_payout(
                ctx.accounts.round.distributable_lamports,
                bet.weight,
                ctx.accounts.round.survivor_weight,
            )
            .ok_or(RugError::InvalidAmount)?
        } else {
            0
        };
        let paid = ctx.accounts.round.paid_lamports;
        require!(
            paid.checked_add(payout).ok_or(RugError::InvalidAmount)?
                <= ctx.accounts.round.distributable_lamports,
            RugError::RoundInsolvent
        );
        if payout > 0 {
            spend_round_funds(
                &mut ctx.accounts.config,
                &mut ctx.accounts.round,
                &ctx.accounts.vault.to_account_info(),
                &ctx.accounts.player.to_account_info(),
                payout,
            )?;
        }
        if counted_survivor {
            let round = &mut ctx.accounts.round;
            round.settled_survivors = round.settled_survivors.saturating_add(1);
        }

        bet.payout = payout;
        bet.escrowed = 0;
        bet.settled = true;
        if !survived {
            bet.rugged = bet.joined;
        }
        Ok(())
    }

    /// Return escrow that is not locked in a live bet.
    /// Unjoined deposits, excess above the joined stake, and bets stuck in a
    /// stalled round (VRF never arrives, flight never starts, or crash never
    /// lands) can be reclaimed by the player. A finished round still settles
    /// through `settle_payout`.
    pub fn refund_escrow(ctx: Context<RefundEscrow>) -> Result<()> {
        let round_status = ctx.accounts.round.status;
        let betting_ends_at = ctx.accounts.round.betting_ends_at;
        let flight_started_at = ctx.accounts.round.flight_started_at;
        let bet = &mut ctx.accounts.player_bet;
        require!(!bet.settled, RugError::AlreadyResolved);
        require_keys_eq!(bet.player, ctx.accounts.player.key(), RugError::Unauthorized);

        let now = Clock::get()?.unix_timestamp;
        let stalled = match round_status {
            STATUS_BETTING => now > betting_ends_at.saturating_add(VRF_TIMEOUT_SECS),
            STATUS_FLYING => now > flight_started_at.saturating_add(FLIGHT_TIMEOUT_SECS),
            _ => false,
        };

        let refund = if !bet.joined || stalled {
            bet.escrowed
        } else if round_status == STATUS_CRASHED || round_status == STATUS_SETTLED {
            bet.escrowed.saturating_sub(bet.amount)
        } else {
            bet.escrowed.saturating_sub(bet.amount)
        };
        require!(refund > 0, RugError::NothingToRefund);
        require!(refund <= bet.escrowed, RugError::InsufficientEscrow);

        release_round_escrow(&mut ctx.accounts.config, &mut ctx.accounts.round, refund)?;
        pay_from_vault(
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            refund,
            ctx.accounts.config.locked_lamports,
        )?;

        bet.escrowed = bet.escrowed.saturating_sub(refund);
        if stalled {
            bet.amount = 0;
            bet.joined = false;
            bet.settled = true;
            bet.rugged = false;
        } else if !bet.joined && round_status != STATUS_BETTING {
            bet.settled = true;
        }
        msg!("refund_escrow player={} amount={}", bet.player, refund);
        Ok(())
    }

    /// Delegate the Round PDA to a MagicBlock ER validator.
    pub fn delegate_round(ctx: Context<DelegateRound>, round_id: u64) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.config.authority,
            RugError::Unauthorized
        );
        let round_id_bytes = round_id.to_le_bytes();
        let (expected, _) =
            Pubkey::find_program_address(&[ROUND_SEED, round_id_bytes.as_ref()], ctx.program_id);
        require_keys_eq!(ctx.accounts.round.key(), expected, RugError::Unauthorized);
        ctx.accounts.delegate_round(
            &ctx.accounts.payer,
            &[ROUND_SEED, round_id_bytes.as_ref()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Delegate a PlayerBet PDA so join/boost/cash-out can run on the ER.
    pub fn delegate_bet(ctx: Context<DelegateBet>) -> Result<()> {
        ctx.accounts.delegate_player_bet(
            &ctx.accounts.payer,
            &[
                BET_SEED,
                ctx.accounts.round.key().as_ref(),
                ctx.accounts.payer.key().as_ref(),
            ],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Commit delegated round state back to Solana without undelegating.
    pub fn commit_round(ctx: Context<CommitRound>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.round.authority,
            RugError::Unauthorized
        );
        ctx.accounts.round.exit(&crate::ID)?;
        commit_accounts(
            &ctx.accounts.payer.to_account_info(),
            vec![&ctx.accounts.round.to_account_info()],
            &ctx.accounts.magic_context.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            None,
        )?;
        Ok(())
    }

    /// Commit and undelegate the round so base-layer settlement can run.
    pub fn undelegate_round(ctx: Context<CommitRound>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.round.authority,
            RugError::Unauthorized
        );
        ctx.accounts.round.exit(&crate::ID)?;
        commit_and_undelegate_accounts(
            &ctx.accounts.payer.to_account_info(),
            vec![&ctx.accounts.round.to_account_info()],
            &ctx.accounts.magic_context.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            None,
        )?;
        Ok(())
    }

    pub fn commit_bet(ctx: Context<CommitBet>) -> Result<()> {
        ctx.accounts.player_bet.exit(&crate::ID)?;
        commit_accounts(
            &ctx.accounts.payer.to_account_info(),
            vec![&ctx.accounts.player_bet.to_account_info()],
            &ctx.accounts.magic_context.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            None,
        )?;
        Ok(())
    }

    pub fn undelegate_bet(ctx: Context<CommitBet>) -> Result<()> {
        ctx.accounts.player_bet.exit(&crate::ID)?;
        commit_and_undelegate_accounts(
            &ctx.accounts.payer.to_account_info(),
            vec![&ctx.accounts.player_bet.to_account_info()],
            &ctx.accounts.magic_context.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            None,
        )?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + Config::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    /// CHECK: vault PDA that holds escrowed lamports
    #[account(
        init,
        payer = authority,
        space = 8,
        seeds = [VAULT_SEED],
        bump
    )]
    pub vault: UncheckedAccount<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::RugRocket>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()))]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenRound<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = authority,
        space = 8 + Round::INIT_SPACE,
        seeds = [ROUND_SEED, config.next_round_id.to_le_bytes().as_ref()],
        bump
    )]
    pub round: Account<'info, Round>,
    pub system_program: Program<'info, System>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestRandomness<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    /// CHECK: MagicBlock oracle queue, validated by the VRF program
    #[account(
        mut,
        constraint =
            oracle_queue.key() == vrf::consts::DEFAULT_QUEUE
            || oracle_queue.key() == vrf::consts::DEFAULT_TEST_QUEUE
            || oracle_queue.key() == vrf::consts::DEFAULT_EPHEMERAL_QUEUE
            || oracle_queue.key() == vrf::consts::DEFAULT_EPHEMERAL_TEST_QUEUE
    )]
    pub oracle_queue: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackCrash<'info> {
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
}

#[derive(Accounts)]
pub struct PrepareBet<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        init,
        payer = player,
        space = 8 + PlayerBet::INIT_SPACE,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
    /// CHECK: vault PDA
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct JoinRound<'info> {
    pub player: Signer<'info>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
}

#[derive(Accounts)]
pub struct ToggleBoost<'info> {
    pub player: Signer<'info>,
    #[account(seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
}

#[derive(Accounts)]
pub struct StartFlight<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
}

#[derive(Accounts)]
pub struct CashOut<'info> {
    pub player: Signer<'info>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
}

#[derive(Accounts)]
pub struct CrashRound<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player_bet.player.as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
}

#[derive(Accounts)]
pub struct CloseRoundPot<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
}

#[derive(Accounts)]
pub struct SettlePayout<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
    /// CHECK: vault PDA
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct RefundEscrow<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        seeds = [BET_SEED, round.key().as_ref(), player.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
    /// CHECK: vault PDA
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: UncheckedAccount<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateRound<'info> {
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = authority)]
    pub config: Account<'info, Config>,
    /// CHECK: Round PDA to delegate. Untyped so Anchor does not rewrite it after ownership moves.
    #[account(mut, del)]
    pub round: UncheckedAccount<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateBet<'info> {
    pub payer: Signer<'info>,
    #[account(seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    /// CHECK: PlayerBet PDA to delegate
    #[account(
        mut,
        del,
        seeds = [BET_SEED, round.key().as_ref(), payer.key().as_ref()],
        bump
    )]
    pub player_bet: UncheckedAccount<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [ROUND_SEED, round.round_id.to_le_bytes().as_ref()],
        bump = round.bump,
        has_one = authority
    )]
    pub round: Account<'info, Round>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitBet<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [BET_SEED, player_bet.round.as_ref(), payer.key().as_ref()],
        bump = player_bet.bump
    )]
    pub player_bet: Account<'info, PlayerBet>,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub authority: Pubkey,
    pub next_round_id: u64,
    /// Lamports reserved for rounds that have not finished settlement.
    pub locked_lamports: u64,
    /// Pot rolled forward after a round with no survivors.
    pub carryover_lamports: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Round {
    pub round_id: u64,
    pub status: u8,
    pub crash_point_bps: u32,
    pub vrf_randomness: [u8; 32],
    pub caller_seed: [u8; 32],
    pub crash_salt: [u8; 32],
    pub crash_commitment: [u8; 32],
    pub vrf_fulfilled: bool,
    pub betting_ends_at: i64,
    pub flight_started_at: i64,
    pub crashed_at_ts: i64,
    pub total_pot: u64,
    /// Deposits still reserved for this round. Payouts and refunds for this
    /// round may use this reserve plus this round's claimed jackpot, never
    /// another round's reserve.
    pub escrow_lamports: u64,
    pub carryover_lamports: u64,
    pub survivor_weight: u128,
    pub survivor_count: u16,
    pub settled_survivors: u16,
    pub player_count: u16,
    pub distributable_lamports: u64,
    pub paid_lamports: u64,
    pub fee_lamports: u64,
    pub rollover_out: u64,
    pub pot_lamports: u64,
    pub pot_closed: bool,
    pub finalized: bool,
    pub authority: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct PlayerBet {
    pub player: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
    pub amount: u64,
    pub escrowed: u64,
    pub joined: bool,
    pub boost: bool,
    pub cashed_out: bool,
    pub rugged: bool,
    pub cashout_bps: u32,
    pub cashout_ts: i64,
    pub payout: u64,
    pub weight: u128,
    pub settled: bool,
    pub bump: u8,
}

#[error_code]
pub enum RugError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Round is not in the required status")]
    BadRoundStatus,
    #[msg("VRF crash point is still pending")]
    VrfPending,
    #[msg("VRF already fulfilled")]
    VrfAlreadyFulfilled,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Bet already joined")]
    AlreadyJoined,
    #[msg("Bet has not joined")]
    NotJoined,
    #[msg("Bet already resolved")]
    AlreadyResolved,
    #[msg("Insufficient escrow")]
    InsufficientEscrow,
    #[msg("Round already crashed")]
    AlreadyCrashed,
    #[msg("Personal boost blowout")]
    PersonalBlowout,
    #[msg("Crash point has not been reached")]
    CrashTooEarly,
    #[msg("No escrow is available to refund")]
    NothingToRefund,
    #[msg("This round cannot cover the payout without another round's escrow")]
    RoundInsolvent,
    #[msg("Lobby is full")]
    LobbyFull,
    #[msg("Crash reveal does not match the stored commitment")]
    BadCrashReveal,
}

pub fn cashout_survives_crash(
    cashed_out: bool,
    cashout_bps: u32,
    cashout_ts: i64,
    crash_point_bps: u32,
    crashed_at_ts: i64,
) -> bool {
    cashed_out && cashout_bps < crash_point_bps && cashout_ts < crashed_at_ts
}

fn reclassify_bet_after_crash(round: &mut Round, bet: &mut PlayerBet, chart_bps: u32) -> Result<()> {
    reclassify_loaded_bet(round, bet, chart_bps)
}

fn reclassify_loaded_bet(round: &mut Round, bet: &mut PlayerBet, chart_bps: u32) -> Result<()> {
    if !bet.joined || bet.settled {
        return Ok(());
    }
    if bet.cashed_out
        && !cashout_survives_crash(
            true,
            bet.cashout_bps,
            bet.cashout_ts,
            round.crash_point_bps,
            round.crashed_at_ts,
        )
    {
        round.survivor_weight = round.survivor_weight.saturating_sub(bet.weight);
        round.survivor_count = round.survivor_count.saturating_sub(1);
        bet.cashed_out = false;
        bet.rugged = true;
        bet.weight = 0;
        bet.payout = 0;
        return Ok(());
    }
    if !bet.cashed_out {
        let personal = personal_multiplier_bps(chart_bps, bet.boost);
        if personal >= round.crash_point_bps || chart_bps >= round.crash_point_bps {
            bet.rugged = true;
            bet.payout = 0;
        }
    }
    Ok(())
}

fn round_reserved(round: &Round) -> Result<u64> {
    round
        .escrow_lamports
        .checked_add(round.carryover_lamports)
        .ok_or(RugError::InvalidAmount.into())
}

fn debit_round_reservation(round: &mut Round, amount: u64) -> Result<()> {
    require!(round_reserved(round)? >= amount, RugError::InsufficientEscrow);
    let from_carryover = amount.min(round.carryover_lamports);
    round.carryover_lamports = round
        .carryover_lamports
        .checked_sub(from_carryover)
        .ok_or(RugError::InsufficientEscrow)?;
    let from_escrow = amount
        .checked_sub(from_carryover)
        .ok_or(RugError::InsufficientEscrow)?;
    round.escrow_lamports = round
        .escrow_lamports
        .checked_sub(from_escrow)
        .ok_or(RugError::InsufficientEscrow)?;
    Ok(())
}

fn reclassify_round_to_jackpot(config: &mut Config, round: &mut Round, amount: u64) -> Result<()> {
    debit_round_reservation(round, amount)?;
    config.carryover_lamports = config
        .carryover_lamports
        .checked_add(amount)
        .ok_or(RugError::InvalidAmount)?;
    Ok(())
}

fn release_round_funds(config: &mut Config, round: &mut Round, amount: u64) -> Result<()> {
    debit_round_reservation(round, amount)?;
    require!(config.locked_lamports >= amount, RugError::InsufficientEscrow);
    config.locked_lamports = config
        .locked_lamports
        .checked_sub(amount)
        .ok_or(RugError::InsufficientEscrow)?;
    Ok(())
}

fn spend_round_funds(
    config: &mut Config,
    round: &mut Round,
    vault: &AccountInfo,
    player: &AccountInfo,
    amount: u64,
) -> Result<()> {
    release_round_funds(config, round, amount)?;
    round.paid_lamports = round
        .paid_lamports
        .checked_add(amount)
        .ok_or(RugError::InvalidAmount)?;
    let rent = Rent::get()?.minimum_balance(vault.data_len());
    let reserved = rent
        .checked_add(config.locked_lamports)
        .ok_or(RugError::RoundInsolvent)?;
    require!(
        vault.lamports() >= reserved.checked_add(amount).ok_or(RugError::RoundInsolvent)?,
        RugError::RoundInsolvent
    );
    **vault.try_borrow_mut_lamports()? -= amount;
    **player.try_borrow_mut_lamports()? += amount;
    Ok(())
}

fn release_round_escrow(config: &mut Config, round: &mut Round, amount: u64) -> Result<()> {
    require!(round.escrow_lamports >= amount, RugError::InsufficientEscrow);
    require!(config.locked_lamports >= amount, RugError::InsufficientEscrow);
    round.escrow_lamports = round
        .escrow_lamports
        .checked_sub(amount)
        .ok_or(RugError::InsufficientEscrow)?;
    config.locked_lamports = config
        .locked_lamports
        .checked_sub(amount)
        .ok_or(RugError::InsufficientEscrow)?;
    Ok(())
}

fn pay_from_vault(
    vault: &AccountInfo,
    player: &AccountInfo,
    amount: u64,
    locked_lamports: u64,
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(vault.data_len());
    let reserved = rent
        .checked_add(locked_lamports)
        .ok_or(RugError::RoundInsolvent)?;
    let available = vault
        .lamports()
        .checked_sub(reserved)
        .ok_or(RugError::RoundInsolvent)?;
    require!(available >= amount, RugError::RoundInsolvent);
    **vault.try_borrow_mut_lamports()? -= amount;
    **player.try_borrow_mut_lamports()? += amount;
    Ok(())
}
