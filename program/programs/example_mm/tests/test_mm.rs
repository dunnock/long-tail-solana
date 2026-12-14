use {
    anchor_lang::{
        prelude::{Clock, Pubkey},
        solana_program::{bpf_loader_upgradeable, instruction::Instruction, system_program},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

fn oracle_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &vol_oracle::id()).0
}

fn mm_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &example_mm::id()).0
}

fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(&[ix], Some(&signers[0].pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?} {:?}", e.err, e.meta.logs))
}

fn requote_ix(keeper: &Pubkey, pool: Pubkey, hour_of: Pubkey, mid: u128) -> Instruction {
    Instruction::new_with_bytes(
        example_mm::id(),
        &example_mm::instruction::Requote { pool, mid_x1e18: mid }.data(),
        example_mm::accounts::Requote {
            keeper: *keeper,
            config: mm_pda(&[example_mm::MM_CONFIG_SEED]),
            hour: oracle_pda(&[b"hour", hour_of.as_ref()]),
            feed: oracle_pda(&[b"feed", pool.as_ref()]),
            quotes: mm_pda(&[example_mm::QUOTES_SEED, pool.as_ref()]),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

#[test]
fn mm_quotes_at_k_sigma_from_the_hour_feed() {
    let mut svm = LiteSVM::new();
    svm.add_program(vol_oracle::id(), include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/vol_oracle.so"))).unwrap();
    svm.add_program(example_mm::id(), include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/example_mm.so"))).unwrap();
    let admin = Keypair::new();
    svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();
    // upgrade authority = admin for both programs, as after `solana program deploy`
    let set_authority = |svm: &mut LiteSVM, program: Pubkey| {
        let pd = Pubkey::find_program_address(&[program.as_ref()], &bpf_loader_upgradeable::ID).0;
        let mut acc = svm.get_account(&pd).unwrap();
        acc.data[12] = 1;
        acc.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(pd, acc).unwrap();
        pd
    };
    let pd = set_authority(&mut svm, vol_oracle::id());
    let mm_pd = set_authority(&mut svm, example_mm::id());

    let config = oracle_pda(&[b"config"]);
    let init = Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Initialize { price_per_day: 10_000_000, publisher: admin.pubkey() }.data(),
        vol_oracle::accounts::Initialize { authority: admin.pubkey(), config, program_data: pd, system_program: system_program::ID }
            .to_account_metas(None),
    );
    send(&mut svm, init, &[&admin]).unwrap();

    let pool = Pubkey::new_unique();
    let other = Pubkey::new_unique();
    let publish = |tier: u8| Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Publish { pool, values: vol_oracle::FeedValues {
            base_mint: Pubkey::new_unique(), sigma_1h_bps: 100, sigma_24h_bps: 500, sigma_7d_bps: 2_000, haircut_bps: 2_000,
            k99_x100: 330, tier, model: 0, flags: 0, reserve_usd: 2_000_000 } }.data(),
        vol_oracle::accounts::Publish { publisher: admin.pubkey(), config, feed: oracle_pda(&[b"feed", pool.as_ref()]), system_program: system_program::ID }
            .to_account_metas(None),
    );
    let publish_hour = |p: Pubkey, mc: u32| Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::PublishHour { pool: p, values: vol_oracle::HourValues { ewma_1h_bps: 120, mc_ewma_1h_bps: mc, fitted_at: 0 } }.data(),
        vol_oracle::accounts::PublishHour { publisher: admin.pubkey(), config, hour: oracle_pda(&[b"hour", p.as_ref()]), system_program: system_program::ID }
            .to_account_metas(None),
    );
    send(&mut svm, publish(1), &[&admin]).unwrap();
    send(&mut svm, publish_hour(pool, 100), &[&admin]).unwrap();
    send(&mut svm, publish_hour(other, 900), &[&admin]).unwrap();

    let keeper = Keypair::new();
    svm.airdrop(&keeper.pubkey(), 1_000_000_000).unwrap();
    let mm_init = |who: &Pubkey| Instruction::new_with_bytes(
        example_mm::id(),
        &example_mm::instruction::Initialize { keeper: keeper.pubkey(), params: example_mm::MmParams {
            k_x100: 100, min_half_spread_bps: 5, max_half_spread_bps: 2_500 } }.data(),
        example_mm::accounts::Initialize { admin: *who, config: mm_pda(&[example_mm::MM_CONFIG_SEED]), program_data: mm_pd, system_program: system_program::ID }
            .to_account_metas(None),
    );
    assert!(send(&mut svm, mm_init(&keeper.pubkey()), &[&keeper]).is_err(), "only the upgrade authority initialises");
    send(&mut svm, mm_init(&admin.pubkey()), &[&admin]).unwrap();

    const MID: u128 = 2_000_000_000_000_000; // 0.002 quote per base, x1e18
    let stranger = Keypair::new();
    svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let err = send(&mut svm, requote_ix(&stranger.pubkey(), pool, pool, MID), &[&stranger]).unwrap_err();
    assert!(err.contains("NotKeeper"), "{err}");
    // another pool's hour feed does not pass the seeds check
    let err = send(&mut svm, requote_ix(&keeper.pubkey(), pool, other, MID), &[&keeper]).unwrap_err();
    assert!(err.contains("ConstraintSeeds"), "{err}");

    let book_key = mm_pda(&[example_mm::QUOTES_SEED, pool.as_ref()]);
    let read = |svm: &LiteSVM| {
        let a = svm.get_account(&book_key).unwrap();
        example_mm::QuoteBook::try_deserialize(&mut a.data.as_slice()).unwrap()
    };
    let rel = |x: u128| x as f64 / MID as f64;
    // calm: market-corrected sigma 1% -> ±1% around 0.002
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    let calm = read(&svm);
    assert!(calm.active && calm.pulled == example_mm::PULLED_NONE && calm.half_spread_bps == 100);
    assert!((rel(calm.bid_x1e18) - (-0.01f64).exp()).abs() < 1e-11 && (rel(calm.ask_x1e18) - 0.01f64.exp()).abs() < 1e-11);
    // turbulent: sigma 3% -> ±3%
    send(&mut svm, publish_hour(pool, 300), &[&admin]).unwrap();
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    let wild = read(&svm);
    assert_eq!(wild.half_spread_bps, 300);
    assert!(wild.ask_x1e18 - wild.bid_x1e18 > 2 * (calm.ask_x1e18 - calm.bid_x1e18));

    // tier D: quotes pulled
    send(&mut svm, publish(3), &[&admin]).unwrap();
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    let off = read(&svm);
    assert!(!off.active && off.pulled == example_mm::PULLED_TIER_D && off.bid_x1e18 == 0 && off.ask_x1e18 == 0);
    send(&mut svm, publish(1), &[&admin]).unwrap();
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    assert!(read(&svm).active);

    // a forecast older than 2 h is for an hour that has passed: quotes pulled
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 2 * 3_600 + 1;
    svm.set_sysvar(&clock);
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    let off = read(&svm);
    assert!(!off.active && off.pulled == example_mm::PULLED_STALE && off.bid_x1e18 == 0);
    // fresh hour feed but a risk feed older than 3 h: still pulled
    clock.unix_timestamp += 3_600;
    svm.set_sysvar(&clock);
    send(&mut svm, publish_hour(pool, 300), &[&admin]).unwrap();
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    assert_eq!(read(&svm).pulled, example_mm::PULLED_STALE);
    send(&mut svm, publish(1), &[&admin]).unwrap();
    send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).unwrap();
    assert!(read(&svm).active);

    // the admin can replace a lost keeper; nobody else can
    let set_config = |who: &Pubkey, new_keeper: Pubkey| Instruction::new_with_bytes(
        example_mm::id(),
        &example_mm::instruction::SetConfig { keeper: new_keeper, params: example_mm::MmParams {
            k_x100: 200, min_half_spread_bps: 5, max_half_spread_bps: 2_500 } }.data(),
        example_mm::accounts::SetConfig { admin: *who, config: mm_pda(&[example_mm::MM_CONFIG_SEED]) }.to_account_metas(None),
    );
    let err = send(&mut svm, set_config(&stranger.pubkey(), stranger.pubkey()), &[&stranger]).unwrap_err();
    assert!(err.contains("NotKeeper"), "{err}");
    let keeper2 = Keypair::new();
    svm.airdrop(&keeper2.pubkey(), 1_000_000_000).unwrap();
    send(&mut svm, set_config(&admin.pubkey(), keeper2.pubkey()), &[&admin]).unwrap();
    assert!(send(&mut svm, requote_ix(&keeper.pubkey(), pool, pool, MID), &[&keeper]).is_err());
    send(&mut svm, requote_ix(&keeper2.pubkey(), pool, pool, MID), &[&keeper2]).unwrap();
    assert_eq!(read(&svm).half_spread_bps, 600); // k = 2 now
}
