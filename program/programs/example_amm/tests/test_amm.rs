use {
    anchor_lang::{
        prelude::Pubkey,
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

fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(&[ix], Some(&signers[0].pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?} {:?}", e.err, e.meta.logs))
}

fn recenter_ix(keeper: &Pubkey, pool: Pubkey, tick: i32) -> Instruction {
    let authority = Pubkey::find_program_address(&[example_amm::AMM_AUTHORITY_SEED], &example_amm::id()).0;
    Instruction::new_with_bytes(
        example_amm::id(),
        &example_amm::instruction::Recenter { pool, current_tick: tick, tick_spacing: 8 }.data(),
        example_amm::accounts::Recenter {
            keeper: *keeper,
            config: Pubkey::find_program_address(&[example_amm::AMM_CONFIG_SEED], &example_amm::id()).0,
            amm_authority: authority,
            subscription: oracle_pda(&[b"sub", authority.as_ref()]),
            feed: oracle_pda(&[b"feed", pool.as_ref()]),
            range: Pubkey::find_program_address(&[b"range", pool.as_ref()], &example_amm::id()).0,
            vol_oracle_program: vol_oracle::id(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

#[test]
fn amm_recenters_only_with_a_subscription() {
    let mut svm = LiteSVM::new();
    svm.add_program(vol_oracle::id(), include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/vol_oracle.so"))).unwrap();
    svm.add_program(example_amm::id(), include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/example_amm.so"))).unwrap();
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
    let amm_pd = set_authority(&mut svm, example_amm::id());

    let config = oracle_pda(&[b"config"]);
    let init = Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Initialize { price_per_day: 10_000_000, publisher: admin.pubkey() }.data(),
        vol_oracle::accounts::Initialize { authority: admin.pubkey(), config, program_data: pd, system_program: system_program::ID }
            .to_account_metas(None),
    );
    send(&mut svm, init, &[&admin]).unwrap();

    let pool = Pubkey::new_unique();
    let publish = |sigma_24h_bps: u32| Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Publish { pool, values: vol_oracle::FeedValues {
            base_mint: Pubkey::new_unique(), sigma_1h_bps: 100, sigma_24h_bps, sigma_7d_bps: 2_000, haircut_bps: 2_000,
            k99_x100: 330, tier: 1, model: 0, flags: 0, reserve_usd: 2_000_000 } }.data(),
        vol_oracle::accounts::Publish { publisher: admin.pubkey(), config, feed: oracle_pda(&[b"feed", pool.as_ref()]), system_program: system_program::ID }
            .to_account_metas(None),
    );
    send(&mut svm, publish(400), &[&admin]).unwrap();

    let keeper = Keypair::new();
    svm.airdrop(&keeper.pubkey(), 1_000_000_000).unwrap();
    let amm_config = Pubkey::find_program_address(&[example_amm::AMM_CONFIG_SEED], &example_amm::id()).0;
    let amm_init = |who: &Pubkey| Instruction::new_with_bytes(
        example_amm::id(),
        &example_amm::instruction::Initialize { keeper: keeper.pubkey() }.data(),
        example_amm::accounts::Initialize { admin: *who, config: amm_config, program_data: amm_pd, system_program: system_program::ID }
            .to_account_metas(None),
    );
    assert!(send(&mut svm, amm_init(&keeper.pubkey()), &[&keeper]).is_err(), "only the upgrade authority initialises");
    send(&mut svm, amm_init(&admin.pubkey()), &[&admin]).unwrap();
    assert!(send(&mut svm, recenter_ix(&keeper.pubkey(), pool, 10_003), &[&keeper]).is_err(), "no subscription yet");

    // the AMM team buys a subscription for the AMM's PDA
    let authority = Pubkey::find_program_address(&[example_amm::AMM_AUTHORITY_SEED], &example_amm::id()).0;
    let sub = Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::SubscribeFor { beneficiary: authority, days: 30 }.data(),
        vol_oracle::accounts::SubscribeFor { payer: admin.pubkey(), config, subscription: oracle_pda(&[b"sub", authority.as_ref()]), system_program: system_program::ID }
            .to_account_metas(None),
    );
    send(&mut svm, sub, &[&admin]).unwrap();

    // a stranger cannot borrow the AMM's subscription through recenter
    let stranger = Keypair::new();
    svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let err = send(&mut svm, recenter_ix(&stranger.pubkey(), pool, 10_003), &[&stranger]).unwrap_err();
    assert!(err.contains("NotKeeper"), "{err}");

    let range_key = Pubkey::find_program_address(&[b"range", pool.as_ref()], &example_amm::id()).0;
    let read = |svm: &LiteSVM| {
        let a = svm.get_account(&range_key).unwrap();
        example_amm::RangeState::try_deserialize(&mut a.data.as_slice()).unwrap()
    };
    // calm: sigma 4% -> +-8% (800 bp -> 801 ticks -> 808 with spacing 8), centred on tick 10000
    send(&mut svm, recenter_ix(&keeper.pubkey(), pool, 10_003), &[&keeper]).unwrap();
    let calm = read(&svm);
    assert_eq!((calm.lower_tick, calm.upper_tick), (10_000 - 808, 10_000 + 808));
    // turbulent: sigma 12% -> +-24% -> wider range
    send(&mut svm, publish(1_200), &[&admin]).unwrap();
    send(&mut svm, recenter_ix(&keeper.pubkey(), pool, 10_003), &[&keeper]).unwrap();
    let wild = read(&svm);
    assert_eq!((wild.lower_tick, wild.upper_tick), (10_000 - 2_408, 10_000 + 2_408));
    assert!(wild.upper_tick - wild.lower_tick > 2 * (calm.upper_tick - calm.lower_tick));
}
