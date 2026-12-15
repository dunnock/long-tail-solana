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
    vol_oracle::{state::*, FeedValues, HourValues},
};

const PRICE: u64 = 10_000_000; // 0.01 SOL per day

struct Env {
    svm: LiteSVM,
    authority: Keypair,
    publisher: Keypair,
    config: Pubkey,
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &vol_oracle::id()).0
}

fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> Result<litesvm::types::TransactionMetadata, String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(&[ix], Some(&signers[0].pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx).map_err(|e| format!("{:?}", e.err))
}

fn read<T: AccountDeserialize>(svm: &LiteSVM, key: &Pubkey) -> T {
    let acc = svm.get_account(key).unwrap();
    T::try_deserialize(&mut acc.data.as_slice()).unwrap()
}

fn program_data() -> Pubkey {
    Pubkey::find_program_address(&[vol_oracle::id().as_ref()], &bpf_loader_upgradeable::ID).0
}

/// LiteSVM deploys with no upgrade authority; set it as `solana program deploy` would.
fn set_upgrade_authority(svm: &mut LiteSVM, authority: &Pubkey) {
    let key = program_data();
    let mut acc = svm.get_account(&key).unwrap();
    acc.data[12] = 1; // Option::Some
    acc.data[13..45].copy_from_slice(authority.as_ref());
    svm.set_account(key, acc).unwrap();
}

fn init_ix(signer: &Pubkey, publisher: &Pubkey) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Initialize { price_per_day: PRICE, publisher: *publisher }.data(),
        vol_oracle::accounts::Initialize {
            authority: *signer,
            config: pda(&[b"config"]),
            program_data: program_data(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

fn setup() -> Env {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/vol_oracle.so"));
    svm.add_program(vol_oracle::id(), bytes).unwrap();
    let authority = Keypair::new();
    let publisher = Keypair::new();
    svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();
    svm.airdrop(&publisher.pubkey(), 10_000_000_000).unwrap();
    set_upgrade_authority(&mut svm, &authority.pubkey());
    let config = pda(&[b"config"]);

    // a stranger cannot front-run initialize
    let stranger = Keypair::new();
    svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    assert!(send(&mut svm, init_ix(&stranger.pubkey(), &stranger.pubkey()), &[&stranger]).is_err());

    send(&mut svm, init_ix(&authority.pubkey(), &publisher.pubkey()), &[&authority]).unwrap();
    // and nobody can initialize twice
    assert!(send(&mut svm, init_ix(&authority.pubkey(), &authority.pubkey()), &[&authority]).is_err());
    Env { svm, authority, publisher, config }
}

fn subscribe_ix(env: &Env, user: &Pubkey, days: u16) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Subscribe { days }.data(),
        vol_oracle::accounts::Subscribe {
            user: *user,
            config: env.config,
            subscription: pda(&[b"sub", user.as_ref()]),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

fn values(tier: u8, haircut_bps: u16) -> FeedValues {
    FeedValues {
        base_mint: Pubkey::new_unique(),
        sigma_1h_bps: 120,
        sigma_24h_bps: 650,
        sigma_7d_bps: 1700,
        haircut_bps,
        k99_x100: 333,
        tier,
        model: 0,
        flags: 0b10_0000,
        reserve_usd: 1_500_000,
    }
}

fn publish_ix(env: &Env, signer: &Pubkey, pool: Pubkey, v: FeedValues) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Publish { pool, values: v }.data(),
        vol_oracle::accounts::Publish {
            publisher: *signer,
            config: env.config,
            feed: pda(&[b"feed", pool.as_ref()]),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

fn quote_ix(pool: Pubkey, value: u64) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::Quote { pool, collateral_value: value }.data(),
        vol_oracle::accounts::Quote { feed: pda(&[b"feed", pool.as_ref()]) }.to_account_metas(None),
    )
}

fn admin_ix(env: &Env, signer: &Pubkey, data: Vec<u8>) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &data,
        vol_oracle::accounts::Admin { authority: *signer, config: env.config }.to_account_metas(None),
    )
}

#[test]
fn subscribe_pays_treasury_and_extends() {
    let mut env = setup();
    let user = Keypair::new();
    env.svm.airdrop(&user.pubkey(), 1_000_000_000).unwrap();
    let before = env.svm.get_balance(&env.config).unwrap();
    let ix = subscribe_ix(&env, &user.pubkey(), 7);
    send(&mut env.svm, ix, &[&user]).unwrap();
    assert_eq!(env.svm.get_balance(&env.config).unwrap() - before, 7 * PRICE);

    let now = env.svm.get_sysvar::<Clock>().unix_timestamp;
    let sub: Subscription = read(&env.svm, &pda(&[b"sub", user.pubkey().as_ref()]));
    assert_eq!(sub.user, user.pubkey());
    assert_eq!(sub.expires_at, now + 7 * 86_400);

    // extending adds to the current expiry, not to now
    let ix = subscribe_ix(&env, &user.pubkey(), 3);
    send(&mut env.svm, ix, &[&user]).unwrap();
    let sub: Subscription = read(&env.svm, &pda(&[b"sub", user.pubkey().as_ref()]));
    assert_eq!(sub.expires_at, now + 10 * 86_400);
    assert_eq!(sub.total_paid, 10 * PRICE);
    let cfg: Config = read(&env.svm, &env.config);
    assert_eq!(cfg.total_days_sold, 10);

    // after expiry, a new subscription starts from now
    let mut clock = env.svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 30 * 86_400;
    env.svm.set_sysvar(&clock);
    let ix = subscribe_ix(&env, &user.pubkey(), 1);
    send(&mut env.svm, ix, &[&user]).unwrap();
    let sub: Subscription = read(&env.svm, &pda(&[b"sub", user.pubkey().as_ref()]));
    assert_eq!(sub.expires_at, clock.unix_timestamp + 86_400);

    let ix = subscribe_ix(&env, &user.pubkey(), 0);
    assert!(send(&mut env.svm, ix, &[&user]).is_err());
    let ix = subscribe_ix(&env, &user.pubkey(), 400);
    assert!(send(&mut env.svm, ix, &[&user]).is_err());
}

#[test]
fn only_publisher_publishes_and_quote_applies_haircut() {
    let mut env = setup();
    let pool = Pubkey::new_unique();
    let pk = env.publisher.pubkey();

    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = publish_ix(&env, &stranger.pubkey(), pool, values(1, 2_000));
    assert!(send(&mut env.svm, ix, &[&stranger]).is_err());

    let ix = publish_ix(&env, &pk, pool, values(1, 10_001));
    assert!(send(&mut env.svm, ix, &[&env.publisher]).is_err(), "haircut > 100% rejected");

    let ix = publish_ix(&env, &pk, pool, values(1, 2_000));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    let feed: VolFeed = read(&env.svm, &pda(&[b"feed", pool.as_ref()]));
    assert_eq!((feed.pool, feed.sigma_24h_bps, feed.haircut_bps, feed.updates), (pool, 650, 2_000, 1));
    let ix = publish_ix(&env, &pk, pool, values(1, 2_500));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    let feed: VolFeed = read(&env.svm, &pda(&[b"feed", pool.as_ref()]));
    assert_eq!((feed.haircut_bps, feed.updates), (2_500, 2));
    let cfg: Config = read(&env.svm, &env.config);
    assert_eq!(cfg.feeds, 1);

    // quote: 1,000,000 collateral at 25% haircut -> 750,000
    let payer = Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    let meta = send(&mut env.svm, quote_ix(pool, 1_000_000), &[&payer]).unwrap();
    let out = u64::from_le_bytes(meta.return_data.data[..8].try_into().unwrap());
    assert_eq!(out, 750_000);

    // stale after 3h
    let mut clock = env.svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 3 * 3_600 + 1;
    env.svm.set_sysvar(&clock);
    assert!(send(&mut env.svm, quote_ix(pool, 1_000_000), &[&payer]).is_err());

    // tier D refused even when fresh
    let ix = publish_ix(&env, &pk, pool, values(3, 2_500));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    assert!(send(&mut env.svm, quote_ix(pool, 1_000_001), &[&payer]).is_err());
}

#[test]
fn withdraw_only_by_authority_and_keeps_rent() {
    let mut env = setup();
    let user = Keypair::new();
    env.svm.airdrop(&user.pubkey(), 1_000_000_000).unwrap();
    let ix = subscribe_ix(&env, &user.pubkey(), 5);
    send(&mut env.svm, ix, &[&user]).unwrap();

    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = admin_ix(&env, &stranger.pubkey(), vol_oracle::instruction::Withdraw { amount: PRICE }.data());
    assert!(send(&mut env.svm, ix, &[&stranger]).is_err());

    let ak = env.authority.pubkey();
    let ix = admin_ix(&env, &ak, vol_oracle::instruction::Withdraw { amount: 5 * PRICE + 1 }.data());
    assert!(send(&mut env.svm, ix, &[&env.authority]).is_err(), "cannot dip into rent");

    let before = env.svm.get_balance(&ak).unwrap();
    let ix = admin_ix(&env, &ak, vol_oracle::instruction::Withdraw { amount: 5 * PRICE }.data());
    send(&mut env.svm, ix, &[&env.authority]).unwrap();
    assert_eq!(env.svm.get_balance(&ak).unwrap() - before, 5 * PRICE - 5_000); // minus the tx fee

    let new_pub = Pubkey::new_unique();
    let ix = admin_ix(&env, &ak, vol_oracle::instruction::SetConfig { price_per_day: 1, publisher: new_pub }.data());
    send(&mut env.svm, ix, &[&env.authority]).unwrap();
    let cfg: Config = read(&env.svm, &env.config);
    assert_eq!((cfg.price_per_day, cfg.publisher), (1, new_pub));
}

fn range_params(horizon: u8, k_x100: u16) -> vol_oracle::RangeParams {
    vol_oracle::RangeParams { horizon, k_x100, min_half_width_bps: 50, max_half_width_bps: 5_000, tick_spacing: 8 }
}

fn vol_range_ix(subscriber: &Pubkey, pool: Pubkey, params: vol_oracle::RangeParams) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::VolRange { pool, params }.data(),
        vol_oracle::accounts::VolRangeAccounts {
            subscriber: *subscriber,
            subscription: pda(&[b"sub", subscriber.as_ref()]),
            feed: pda(&[b"feed", pool.as_ref()]),
        }
        .to_account_metas(None),
    )
}

fn subscribe_for_ix(env: &Env, payer: &Pubkey, beneficiary: Pubkey, days: u16) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::SubscribeFor { beneficiary, days }.data(),
        vol_oracle::accounts::SubscribeFor {
            payer: *payer,
            config: env.config,
            subscription: pda(&[b"sub", beneficiary.as_ref()]),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

#[test]
fn range_math() {
    use vol_oracle::compute_range;
    // 650 bp sigma x 2.00 = 1300 bp -> 1300 * 1.00005 = 1300.065 -> 1301 ticks -> spacing 8 -> 1304
    assert_eq!(compute_range(650, &range_params(1, 200)).unwrap(), (1_300, 1_304));
    // clamped below and above
    assert_eq!(compute_range(10, &range_params(1, 200)).unwrap().0, 50);
    assert_eq!(compute_range(9_000, &range_params(1, 200)).unwrap().0, 5_000);
    // lower vol -> narrower range
    assert!(compute_range(300, &range_params(1, 200)).unwrap().1 < compute_range(900, &range_params(1, 200)).unwrap().1);
    let mut bad = range_params(3, 200);
    assert!(compute_range(650, &bad).is_err());
    bad = range_params(1, 0);
    assert!(compute_range(650, &bad).is_err());
}

#[test]
fn vol_range_is_subscriber_only() {
    use anchor_lang::AnchorDeserialize;
    let mut env = setup();
    let pool = Pubkey::new_unique();
    let pk = env.publisher.pubkey();
    let ix = publish_ix(&env, &pk, pool, values(1, 2_000));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();

    // a wallet without a subscription is refused (its Subscription PDA does not exist)
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    assert!(send(&mut env.svm, vol_range_ix(&stranger.pubkey(), pool, range_params(1, 200)), &[&stranger]).is_err());

    // subscriber: gets the range as return data
    let amm = Keypair::new();
    env.svm.airdrop(&amm.pubkey(), 1_000_000_000).unwrap();
    let ix = subscribe_ix(&env, &amm.pubkey(), 2);
    send(&mut env.svm, ix, &[&amm]).unwrap();
    let meta = send(&mut env.svm, vol_range_ix(&amm.pubkey(), pool, range_params(1, 200)), &[&amm]).unwrap();
    let r = vol_oracle::VolRange::try_from_slice(&meta.return_data.data).unwrap();
    assert_eq!((r.half_width_bps, r.tick_half_width, r.sigma_bps, r.tier), (1_300, 1_304, 650, 1));
    let meta = send(&mut env.svm, vol_range_ix(&amm.pubkey(), pool, range_params(0, 200)), &[&amm]).unwrap();
    let r1h = vol_oracle::VolRange::try_from_slice(&meta.return_data.data).unwrap();
    assert_eq!(r1h.sigma_bps, 120);

    // borrowing someone else's subscription: the PDA must belong to the signer
    let mut ix = vol_range_ix(&stranger.pubkey(), pool, range_params(1, 200));
    ix.accounts[1].pubkey = pda(&[b"sub", amm.pubkey().as_ref()]);
    assert!(send(&mut env.svm, ix, &[&stranger]).is_err());

    // a subscription bought for another key (e.g. an AMM program PDA) works for that key only
    let beneficiary = Keypair::new();
    env.svm.airdrop(&beneficiary.pubkey(), 1_000_000_000).unwrap();
    let ix = subscribe_for_ix(&env, &amm.pubkey(), beneficiary.pubkey(), 1);
    send(&mut env.svm, ix, &[&amm]).unwrap();
    assert!(send(&mut env.svm, vol_range_ix(&beneficiary.pubkey(), pool, range_params(1, 150)), &[&beneficiary]).is_ok());

    // stale feed refused (2 h 59 m is fine, 3 h + 1 s is not)
    let mut clock = env.svm.get_sysvar::<Clock>();
    clock.unix_timestamp += 3 * 3_600 + 1;
    env.svm.set_sysvar(&clock);
    assert!(send(&mut env.svm, vol_range_ix(&amm.pubkey(), pool, range_params(1, 200)), &[&amm]).is_err());

    // expired subscription refused even with a fresh feed
    clock.unix_timestamp += 2 * 86_400;
    env.svm.set_sysvar(&clock);
    let ix = publish_ix(&env, &pk, pool, values(1, 2_000));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    assert!(send(&mut env.svm, vol_range_ix(&amm.pubkey(), pool, range_params(1, 200)), &[&amm]).is_err());
}

fn hour_values(ewma: u32, mc: u32, fitted_at: i64) -> HourValues {
    HourValues { ewma_1h_bps: ewma, mc_ewma_1h_bps: mc, fitted_at }
}

fn publish_hour_ix(env: &Env, signer: &Pubkey, pool: Pubkey, v: HourValues) -> Instruction {
    Instruction::new_with_bytes(
        vol_oracle::id(),
        &vol_oracle::instruction::PublishHour { pool, values: v }.data(),
        vol_oracle::accounts::PublishHour {
            publisher: *signer,
            config: env.config,
            hour: pda(&[b"hour", pool.as_ref()]),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

#[test]
fn only_publisher_publishes_hour_feed_with_both_sigmas() {
    let mut env = setup();
    let pool = Pubkey::new_unique();
    let pk = env.publisher.pubkey();
    let now = env.svm.get_sysvar::<Clock>().unix_timestamp;

    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = publish_hour_ix(&env, &stranger.pubkey(), pool, hour_values(97, 55, now));
    assert!(send(&mut env.svm, ix, &[&stranger]).is_err(), "stranger refused");
    let ix = publish_hour_ix(&env, &pk, pool, hour_values(97, 0, now));
    assert!(send(&mut env.svm, ix, &[&env.publisher]).is_err(), "zero sigma refused");
    let ix = publish_hour_ix(&env, &pk, pool, hour_values(0, 55, now));
    assert!(send(&mut env.svm, ix, &[&env.publisher]).is_err(), "zero EWMA sigma refused");
    let ix = publish_hour_ix(&env, &pk, pool, hour_values(97, 55, now + 3_600));
    assert!(send(&mut env.svm, ix, &[&env.publisher]).is_err(), "fit time in the future refused");

    let ix = publish_hour_ix(&env, &pk, pool, hour_values(97, 55, now - 60));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    let h: HourFeed = read(&env.svm, &pda(&[b"hour", pool.as_ref()]));
    assert_eq!((h.pool, h.ewma_1h_bps, h.mc_ewma_1h_bps, h.fitted_at, h.updates), (pool, 97, 55, now - 60, 1));
    let ix = publish_hour_ix(&env, &pk, pool, hour_values(90, 60, now - 60));
    send(&mut env.svm, ix, &[&env.publisher]).unwrap();
    let h: HourFeed = read(&env.svm, &pda(&[b"hour", pool.as_ref()]));
    assert_eq!((h.ewma_1h_bps, h.mc_ewma_1h_bps, h.updates), (90, 60, 2));
    // separate from the VolFeed: no VolFeed was created
    assert!(env.svm.get_account(&pda(&[b"feed", pool.as_ref()])).is_none());
}
