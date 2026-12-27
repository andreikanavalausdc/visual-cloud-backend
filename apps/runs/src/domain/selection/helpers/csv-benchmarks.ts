// Frankfurt, 2026-12-26. Medians of five samples at each input size. See docs/runs.md for units and assumptions.
export const benchmarks = {
  validate: [
    {
      bytes: 372,
      out: 372,
      options: [
        {
          runtime: 'WORKER',
          ms: 2.540361999999732,
          nano: 159.15551602701166,
        },
        {
          runtime: 'LAMBDA',
          ms: 276.4584850000101,
          nano: 1200.002,
        },
        {
          runtime: 'FARGATE',
          ms: 15619.563330999983,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 27169,
      out: 27169,
      options: [
        {
          runtime: 'WORKER',
          ms: 10.92154400004074,
          nano: 689.0228771623582,
        },
        {
          runtime: 'LAMBDA',
          ms: 707.0354369999841,
          nano: 3791.67385,
        },
        {
          runtime: 'FARGATE',
          ms: 16906.318992000015,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 271594,
      out: 271594,
      options: [
        {
          runtime: 'WORKER',
          ms: 55.02951100000064,
          nano: 3474.8294652110167,
        },
        {
          runtime: 'LAMBDA',
          ms: 489.91173100005835,
          nano: 2883.3387000000002,
        },
        {
          runtime: 'FARGATE',
          ms: 14679.115668999999,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 2796416,
      out: 2796416,
      options: [
        {
          runtime: 'WORKER',
          ms: 287.4925040000235,
          nano: 18158.726250815223,
        },
        {
          runtime: 'LAMBDA',
          ms: 1337.4132260000333,
          nano: 10350.0203,
        },
        {
          runtime: 'FARGATE',
          ms: 16327.480079,
          nano: 946333.3333333334,
        },
      ],
    },
  ],
  filter_EQ: [
    {
      bytes: 372,
      out: 288,
      options: [
        {
          runtime: 'WORKER',
          ms: 0.9089649999514222,
          nano: 56.05644430118714,
        },
        {
          runtime: 'LAMBDA',
          ms: 153.04927399998996,
          nano: 575.0007499999999,
        },
        {
          runtime: 'FARGATE',
          ms: 15460.502758999995,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 27169,
      out: 20623,
      options: [
        {
          runtime: 'WORKER',
          ms: 21.61606299993582,
          nano: 1364.2714429757339,
        },
        {
          runtime: 'LAMBDA',
          ms: 350.4058439999353,
          nano: 1966.6702,
        },
        {
          runtime: 'FARGATE',
          ms: 17542.925627,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 271594,
      out: 202730,
      options: [
        {
          runtime: 'WORKER',
          ms: 96.92101700000057,
          nano: 6121.4057867062575,
        },
        {
          runtime: 'LAMBDA',
          ms: 581.7864880000052,
          nano: 3858.3406499999996,
        },
        {
          runtime: 'FARGATE',
          ms: 15415.788986000001,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 2796416,
      out: 2088341,
      options: [
        {
          runtime: 'WORKER',
          ms: 680.6835730000166,
          nano: 42995.80898014064,
        },
        {
          runtime: 'LAMBDA',
          ms: 1846.4864279999747,
          nano: 14591.695450000001,
        },
        {
          runtime: 'FARGATE',
          ms: 16224.546901999973,
          nano: 946333.3333333334,
        },
      ],
    },
  ],
  filter_GT: [
    {
      bytes: 288,
      out: 179,
      options: [
        {
          runtime: 'WORKER',
          ms: 0.7098579999874346,
          nano: 43.6807883762626,
        },
        {
          runtime: 'LAMBDA',
          ms: 170.12371200002963,
          nano: 508.33394999999996,
        },
        {
          runtime: 'FARGATE',
          ms: 16116.150370999938,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 20623,
      out: 11134,
      options: [
        {
          runtime: 'WORKER',
          ms: 7.396655000047758,
          nano: 466.42265316146796,
        },
        {
          runtime: 'LAMBDA',
          ms: 198.27588500001002,
          nano: 833.3346,
        },
        {
          runtime: 'FARGATE',
          ms: 15416.857318999995,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 202730,
      out: 108132,
      options: [
        {
          runtime: 'WORKER',
          ms: 43.54566599999089,
          nano: 2749.7720395407623,
        },
        {
          runtime: 'LAMBDA',
          ms: 341.3265099999262,
          nano: 2250.0040999999997,
        },
        {
          runtime: 'FARGATE',
          ms: 16978.949107000022,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 2088341,
      out: 1120412,
      options: [
        {
          runtime: 'WORKER',
          ms: 463.7780190000776,
          nano: 29267.30268675147,
        },
        {
          runtime: 'LAMBDA',
          ms: 1310.2890899999766,
          nano: 10125.01985,
        },
        {
          runtime: 'FARGATE',
          ms: 14813.305859000073,
          nano: 946333.3333333334,
        },
      ],
    },
  ],
  transform: [
    {
      bytes: 179,
      out: 181,
      options: [
        {
          runtime: 'WORKER',
          ms: 0.6738080000504851,
          nano: 41.355591643306205,
        },
        {
          runtime: 'LAMBDA',
          ms: 150.2977050000045,
          nano: 425.00045,
        },
        {
          runtime: 'FARGATE',
          ms: 14983.737258000067,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 11134,
      out: 11136,
      options: [
        {
          runtime: 'WORKER',
          ms: 6.635903999907896,
          nano: 418.08300685928737,
        },
        {
          runtime: 'LAMBDA',
          ms: 192.20020900003146,
          nano: 591.66745,
        },
        {
          runtime: 'FARGATE',
          ms: 17285.022792000003,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 108132,
      out: 108134,
      options: [
        {
          runtime: 'WORKER',
          ms: 65.78676600000472,
          nano: 4154.4773335732325,
        },
        {
          runtime: 'LAMBDA',
          ms: 339.1190620000125,
          nano: 1825.00325,
        },
        {
          runtime: 'FARGATE',
          ms: 16763.736239000005,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 1120412,
      out: 1120414,
      options: [
        {
          runtime: 'WORKER',
          ms: 355.8474419999402,
          nano: 22476.891244270075,
        },
        {
          runtime: 'LAMBDA',
          ms: 1034.0965139999753,
          nano: 7841.68195,
        },
        {
          runtime: 'FARGATE',
          ms: 15105.475835000048,
          nano: 946333.3333333334,
        },
      ],
    },
  ],
  export: [
    {
      bytes: 181,
      out: 181,
      options: [
        {
          runtime: 'WORKER',
          ms: 0.4764570000115782,
          nano: 28.029074918726486,
        },
        {
          runtime: 'LAMBDA',
          ms: 161.92651799996383,
          nano: 441.66715,
        },
        {
          runtime: 'FARGATE',
          ms: 15953.378681999864,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 11136,
      out: 11136,
      options: [
        {
          runtime: 'WORKER',
          ms: 4.0492750000012165,
          nano: 254.75199084477106,
        },
        {
          runtime: 'LAMBDA',
          ms: 182.28044699993916,
          nano: 608.3341499999999,
        },
        {
          runtime: 'FARGATE',
          ms: 14779.306302999998,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 108134,
      out: 108134,
      options: [
        {
          runtime: 'WORKER',
          ms: 32.089591000003566,
          nano: 2026.267713903891,
        },
        {
          runtime: 'LAMBDA',
          ms: 262.6546930000186,
          nano: 1258.33545,
        },
        {
          runtime: 'FARGATE',
          ms: 18232.919296999986,
          nano: 946333.3333333334,
        },
      ],
    },
    {
      bytes: 1120414,
      out: 1120414,
      options: [
        {
          runtime: 'WORKER',
          ms: 339.11067699990235,
          nano: 21418.499842675166,
        },
        {
          runtime: 'LAMBDA',
          ms: 889.3688949999632,
          nano: 6550.0127,
        },
        {
          runtime: 'FARGATE',
          ms: 15227.540565999923,
          nano: 946333.3333333334,
        },
      ],
    },
  ],
};
