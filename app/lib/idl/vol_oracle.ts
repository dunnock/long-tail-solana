/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/vol_oracle.json`.
 */
export type VolOracle = {
  "address": "HVoW5J54MRsQsEkEWHcT9NNcKREKLRWADNLAB6iMwUJt",
  "metadata": {
    "name": "volOracle",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Long Tail volatility + risk oracle: subscriptions and per-pool vol feeds"
  },
  "docs": [
    "Long Tail: volatility and liquidity-risk feeds for long-tail Solana pools, computed",
    "off-chain from CoinGecko onchain OHLCV and published here; SOL subscriptions for the API."
  ],
  "instructions": [
    {
      "name": "initialize",
      "discriminator": [
        175,
        175,
        109,
        31,
        13,
        152,
        155,
        237
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "programData",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  245,
                  27,
                  213,
                  39,
                  174,
                  188,
                  94,
                  111,
                  40,
                  241,
                  201,
                  101,
                  250,
                  239,
                  120,
                  234,
                  110,
                  141,
                  113,
                  152,
                  80,
                  106,
                  172,
                  225,
                  138,
                  92,
                  140,
                  246,
                  123,
                  151,
                  234,
                  105
                ]
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                2,
                168,
                246,
                145,
                78,
                136,
                161,
                176,
                226,
                16,
                21,
                62,
                247,
                99,
                174,
                43,
                0,
                194,
                185,
                61,
                22,
                193,
                36,
                210,
                192,
                83,
                122,
                16,
                4,
                128,
                0,
                0
              ]
            }
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "pricePerDay",
          "type": "u64"
        },
        {
          "name": "publisher",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "publish",
      "discriminator": [
        129,
        177,
        182,
        160,
        184,
        224,
        219,
        5
      ],
      "accounts": [
        {
          "name": "publisher",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "feed",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  100
                ]
              },
              {
                "kind": "arg",
                "path": "pool"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "pool",
          "type": "pubkey"
        },
        {
          "name": "values",
          "type": {
            "defined": {
              "name": "feedValues"
            }
          }
        }
      ]
    },
    {
      "name": "publishModel",
      "docs": [
        "Next-hour sigma from the off-chain BTC/SOL/news model (ModelFeed, seeds [b\"model\", pool])."
      ],
      "discriminator": [
        71,
        49,
        178,
        147,
        231,
        157,
        236,
        45
      ],
      "accounts": [
        {
          "name": "publisher",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "model",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  111,
                  100,
                  101,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "pool"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "pool",
          "type": "pubkey"
        },
        {
          "name": "values",
          "type": {
            "defined": {
              "name": "modelValues"
            }
          }
        }
      ]
    },
    {
      "name": "quote",
      "discriminator": [
        149,
        42,
        109,
        247,
        134,
        146,
        213,
        123
      ],
      "accounts": [
        {
          "name": "feed",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  100
                ]
              },
              {
                "kind": "arg",
                "path": "pool"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "pool",
          "type": "pubkey"
        },
        {
          "name": "collateralValue",
          "type": "u64"
        }
      ],
      "returns": "u64"
    },
    {
      "name": "setConfig",
      "discriminator": [
        108,
        158,
        154,
        175,
        212,
        98,
        52,
        66
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "pricePerDay",
          "type": "u64"
        },
        {
          "name": "publisher",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "subscribe",
      "discriminator": [
        254,
        28,
        191,
        138,
        156,
        179,
        183,
        53
      ],
      "accounts": [
        {
          "name": "user",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "subscription",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "user"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "days",
          "type": "u16"
        }
      ]
    },
    {
      "name": "subscribeFor",
      "discriminator": [
        196,
        196,
        169,
        178,
        246,
        104,
        171,
        74
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "subscription",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98
                ]
              },
              {
                "kind": "arg",
                "path": "beneficiary"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "beneficiary",
          "type": "pubkey"
        },
        {
          "name": "days",
          "type": "u16"
        }
      ]
    },
    {
      "name": "volRange",
      "docs": [
        "Subscriber-only: volatility-scaled liquidity range for an AMM (see VolRange)."
      ],
      "discriminator": [
        24,
        221,
        155,
        164,
        225,
        70,
        13,
        1
      ],
      "accounts": [
        {
          "name": "subscriber",
          "signer": true
        },
        {
          "name": "subscription",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  117,
                  98
                ]
              },
              {
                "kind": "account",
                "path": "subscriber"
              }
            ]
          }
        },
        {
          "name": "feed",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  100
                ]
              },
              {
                "kind": "arg",
                "path": "pool"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "pool",
          "type": "pubkey"
        },
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "rangeParams"
            }
          }
        }
      ],
      "returns": {
        "defined": {
          "name": "volRange"
        }
      }
    },
    {
      "name": "withdraw",
      "discriminator": [
        183,
        18,
        70,
        156,
        148,
        109,
        161,
        34
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "modelFeed",
      "discriminator": [
        44,
        98,
        248,
        95,
        181,
        226,
        44,
        67
      ]
    },
    {
      "name": "subscription",
      "discriminator": [
        64,
        7,
        26,
        135,
        102,
        132,
        98,
        33
      ]
    },
    {
      "name": "volFeed",
      "discriminator": [
        103,
        172,
        33,
        215,
        159,
        255,
        192,
        179
      ]
    }
  ],
  "events": [
    {
      "name": "modelPublished",
      "discriminator": [
        55,
        100,
        14,
        140,
        117,
        242,
        43,
        186
      ]
    },
    {
      "name": "published",
      "discriminator": [
        209,
        213,
        222,
        168,
        97,
        205,
        86,
        206
      ]
    },
    {
      "name": "subscribed",
      "discriminator": [
        135,
        59,
        105,
        76,
        190,
        236,
        138,
        228
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Only the config authority can do this"
    },
    {
      "code": 6001,
      "name": "notPublisher",
      "msg": "Only the configured publisher can publish feeds"
    },
    {
      "code": 6002,
      "name": "badDays",
      "msg": "Days must be between 1 and 366"
    },
    {
      "code": 6003,
      "name": "overflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6004,
      "name": "badFeedValue",
      "msg": "Bad feed value (haircut <= 10000 bps, tier <= 3; model: sigma_1h > 0, lags > 0, fitted_at not in the future)"
    },
    {
      "code": 6005,
      "name": "insufficientFunds",
      "msg": "Withdrawal would leave the treasury below rent exemption"
    },
    {
      "code": 6006,
      "name": "staleFeed",
      "msg": "Vol feed is stale"
    },
    {
      "code": 6007,
      "name": "tierD",
      "msg": "Pool is tier D: not accepted as collateral"
    },
    {
      "code": 6008,
      "name": "wrongFeed",
      "msg": "Feed account does not match the pool"
    },
    {
      "code": 6009,
      "name": "subscriptionExpired",
      "msg": "No active subscription for this signer"
    },
    {
      "code": 6010,
      "name": "badRangeParams",
      "msg": "Range params: horizon 0..=2, k_x100 > 0, tick_spacing > 0, min <= max"
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Global settings; also holds the subscription payments (the treasury)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "publisher",
            "type": "pubkey"
          },
          {
            "name": "pricePerDay",
            "type": "u64"
          },
          {
            "name": "totalDaysSold",
            "type": "u64"
          },
          {
            "name": "feeds",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "feedValues",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseMint",
            "type": "pubkey"
          },
          {
            "name": "sigma1hBps",
            "type": "u32"
          },
          {
            "name": "sigma24hBps",
            "type": "u32"
          },
          {
            "name": "sigma7dBps",
            "type": "u32"
          },
          {
            "name": "haircutBps",
            "type": "u16"
          },
          {
            "name": "k99X100",
            "type": "u16"
          },
          {
            "name": "tier",
            "type": "u8"
          },
          {
            "name": "model",
            "type": "u8"
          },
          {
            "name": "flags",
            "type": "u16"
          },
          {
            "name": "reserveUsd",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "modelFeed",
      "docs": [
        "Next-hour volatility from the off-chain BTC/SOL/news model (engine/longtail/harx.py):",
        "seeds [b\"model\", pool]. Published only while at least one subscription is active.",
        "Sigmas are in basis points of price over the horizon (not annualised)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "sigma1hBps",
            "docs": [
              "next-hour sigma: the model's main output (hold-out results: app /calibration, model.json)"
            ],
            "type": "u32"
          },
          {
            "name": "sigma24hBps",
            "docs": [
              "next-24h sigma from the model's recursion (experimental; VolFeed keeps the calibrated 24h sigma)"
            ],
            "type": "u32"
          },
          {
            "name": "btcSigma1hBps",
            "docs": [
              "the model's own next-hour forecasts for BTC and SOL (inputs, for transparency)"
            ],
            "type": "u32"
          },
          {
            "name": "solSigma1hBps",
            "type": "u32"
          },
          {
            "name": "newsAgeH",
            "docs": [
              "hours since the last coin-specific CoinGecko news item; u16::MAX = none in the last ~2 days"
            ],
            "type": "u16"
          },
          {
            "name": "lags",
            "docs": [
              "lags N of the fitted model"
            ],
            "type": "u8"
          },
          {
            "name": "fittedAt",
            "docs": [
              "when the coefficients were fitted (unix s)"
            ],
            "type": "i64"
          },
          {
            "name": "updatedAt",
            "type": "i64"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "updates",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "modelPublished",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "sigma1hBps",
            "type": "u32"
          },
          {
            "name": "sigma24hBps",
            "type": "u32"
          },
          {
            "name": "newsAgeH",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "modelValues",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "sigma1hBps",
            "type": "u32"
          },
          {
            "name": "sigma24hBps",
            "type": "u32"
          },
          {
            "name": "btcSigma1hBps",
            "type": "u32"
          },
          {
            "name": "solSigma1hBps",
            "type": "u32"
          },
          {
            "name": "newsAgeH",
            "type": "u16"
          },
          {
            "name": "lags",
            "type": "u8"
          },
          {
            "name": "fittedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "published",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "sigma24hBps",
            "type": "u32"
          },
          {
            "name": "haircutBps",
            "type": "u16"
          },
          {
            "name": "tier",
            "type": "u8"
          },
          {
            "name": "flags",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "rangeParams",
      "docs": [
        "Parameters of `vol_range`: half-width = k * sigma(horizon), clamped to [min, max] bps."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "horizon",
            "docs": [
              "0 = 1h, 1 = 24h, 2 = 7d: match it to how often the AMM re-centres its range"
            ],
            "type": "u8"
          },
          {
            "name": "kX100",
            "docs": [
              "multiplier x100 (200 = 2.00 sigma)"
            ],
            "type": "u16"
          },
          {
            "name": "minHalfWidthBps",
            "type": "u32"
          },
          {
            "name": "maxHalfWidthBps",
            "type": "u32"
          },
          {
            "name": "tickSpacing",
            "docs": [
              "the CLMM's tick spacing; the tick half-width is rounded up to a multiple of it"
            ],
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "subscribed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "days",
            "type": "u16"
          },
          {
            "name": "paid",
            "type": "u64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "subscription",
      "docs": [
        "One per wallet: seeds [b\"sub\", user]. Anyone can check `expires_at` onchain."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "totalPaid",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "volFeed",
      "docs": [
        "Risk numbers per pool: seeds [b\"feed\", pool]. Sigmas are in basis points of price",
        "over the horizon (not annualised)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "baseMint",
            "type": "pubkey"
          },
          {
            "name": "sigma1hBps",
            "type": "u32"
          },
          {
            "name": "sigma24hBps",
            "type": "u32"
          },
          {
            "name": "sigma7dBps",
            "type": "u32"
          },
          {
            "name": "haircutBps",
            "docs": [
              "collateral haircut for a 24h liquidation horizon at the reference size"
            ],
            "type": "u16"
          },
          {
            "name": "k99X100",
            "docs": [
              "out-of-sample 99% |z| multiplier x100"
            ],
            "type": "u16"
          },
          {
            "name": "tier",
            "docs": [
              "0 = A .. 3 = D"
            ],
            "type": "u8"
          },
          {
            "name": "model",
            "docs": [
              "0 = ewma, 1 = close-to-close, 2 = parkinson, 3 = garman-klass"
            ],
            "type": "u8"
          },
          {
            "name": "flags",
            "docs": [
              "risk flag bits, see engine/longtail/risk.py FLAG_BITS"
            ],
            "type": "u16"
          },
          {
            "name": "reserveUsd",
            "type": "u64"
          },
          {
            "name": "updatedAt",
            "type": "i64"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "updates",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "volRange",
      "docs": [
        "Returned by `vol_range`. The range is symmetric in log price:",
        "[P * e^-w, P * e^+w] with w = half_width_bps / 10_000, i.e. current tick -/+ tick_half_width."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "halfWidthBps",
            "type": "u32"
          },
          {
            "name": "tickHalfWidth",
            "type": "i32"
          },
          {
            "name": "sigmaBps",
            "type": "u32"
          },
          {
            "name": "tier",
            "type": "u8"
          },
          {
            "name": "flags",
            "type": "u16"
          },
          {
            "name": "updatedAt",
            "type": "i64"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "configSeed",
      "type": "bytes",
      "value": "[99, 111, 110, 102, 105, 103]"
    },
    {
      "name": "feedSeed",
      "type": "bytes",
      "value": "[102, 101, 101, 100]"
    },
    {
      "name": "modelSeed",
      "type": "bytes",
      "value": "[109, 111, 100, 101, 108]"
    },
    {
      "name": "subSeed",
      "type": "bytes",
      "value": "[115, 117, 98]"
    }
  ]
};
