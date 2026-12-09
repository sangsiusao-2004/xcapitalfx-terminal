// TỰ ĐỘNG SINH từ backtest/v2/timeframes.js (phí 0.4 USD/lệnh). Không sửa tay — chạy lại backtest rồi sinh lại.
// tier: proven = khoảng tin cậy 95% trên 0; promising = mọi giai đoạn đều dương; neutral = quanh 0; losing = khoảng tin cậy dưới 0.
module.exports = Object.freeze({
  "1m": {
    "label": "M1",
    "style": "Lướt sóng siêu ngắn (scalping)",
    "data": "PAXGUSDT + XAUUSDT 1 phút 12/2024–12/2026",
    "trades": 34239,
    "perYear": 17145,
    "winRate": 29.7,
    "expectancyR": -0.189,
    "ci95": [
      -0.252,
      -0.133
    ],
    "avgWinR": 1.72,
    "maxDrawdownR": 6488,
    "longestLosingStreak": 49,
    "medianRiskUsd": 2.59,
    "periods": [
      {
        "name": "2025 (PAXG)",
        "expectancyR": -0.252,
        "winRate": 29.3,
        "n": 17336
      },
      {
        "name": "2026 (XAUUSDT)",
        "expectancyR": -0.124,
        "winRate": 30.2,
        "n": 16903
      }
    ],
    "tier": "losing"
  },
  "5m": {
    "label": "M5",
    "style": "Lướt sóng (scalping)",
    "data": "PAXGUSDT + XAUUSDT 1 phút 12/2024–12/2026",
    "trades": 6289,
    "perYear": 3150,
    "winRate": 29.3,
    "expectancyR": -0.107,
    "ci95": [
      -0.168,
      -0.052
    ],
    "avgWinR": 1.62,
    "maxDrawdownR": 687.9,
    "longestLosingStreak": 25,
    "medianRiskUsd": 6.95,
    "periods": [
      {
        "name": "2025 (PAXG)",
        "expectancyR": -0.147,
        "winRate": 28.2,
        "n": 3130
      },
      {
        "name": "2026 (XAUUSDT)",
        "expectancyR": -0.067,
        "winRate": 30.4,
        "n": 3159
      }
    ],
    "tier": "losing"
  },
  "15m": {
    "label": "M15",
    "style": "Lướt sóng / trong phiên",
    "data": "PAXGUSDT + XAUUSDT 1 phút 12/2024–12/2026",
    "trades": 2044,
    "perYear": 1025,
    "winRate": 32.4,
    "expectancyR": -0.011,
    "ci95": [
      -0.078,
      0.054
    ],
    "avgWinR": 1.57,
    "maxDrawdownR": 81.9,
    "longestLosingStreak": 18,
    "medianRiskUsd": 13.55,
    "periods": [
      {
        "name": "2025 (PAXG)",
        "expectancyR": -0.034,
        "winRate": 31.5,
        "n": 998
      },
      {
        "name": "2026 (XAUUSDT)",
        "expectancyR": 0.011,
        "winRate": 33.4,
        "n": 1046
      }
    ],
    "tier": "neutral"
  },
  "30m": {
    "label": "M30",
    "style": "Giao dịch trong ngày",
    "data": "PAXGUSDT + XAUUSDT 1 phút 12/2024–12/2026",
    "trades": 967,
    "perYear": 485,
    "winRate": 35.7,
    "expectancyR": 0.09,
    "ci95": [
      -0.005,
      0.183
    ],
    "avgWinR": 1.57,
    "maxDrawdownR": 39.8,
    "longestLosingStreak": 13,
    "medianRiskUsd": 19.96,
    "periods": [
      {
        "name": "2025 (PAXG)",
        "expectancyR": 0.101,
        "winRate": 34.7,
        "n": 475
      },
      {
        "name": "2026 (XAUUSDT)",
        "expectancyR": 0.08,
        "winRate": 36.6,
        "n": 492
      }
    ],
    "tier": "promising"
  },
  "1h": {
    "label": "1H",
    "style": "Giao dịch trong ngày",
    "data": "PAXGUSDT 1H 09/2020–12/2026",
    "trades": 1263,
    "perYear": 202,
    "winRate": 32.3,
    "expectancyR": -0.011,
    "ci95": [
      -0.092,
      0.066
    ],
    "avgWinR": 1.46,
    "maxDrawdownR": 108.3,
    "longestLosingStreak": 17,
    "medianRiskUsd": 16.24,
    "periods": [
      {
        "name": "2020–06/2024",
        "expectancyR": -0.139,
        "winRate": 28.2,
        "n": 710
      },
      {
        "name": "07/2024–2026",
        "expectancyR": 0.153,
        "winRate": 37.6,
        "n": 553
      }
    ],
    "tier": "neutral"
  },
  "4h": {
    "label": "4H",
    "style": "Giữ lệnh vài ngày (swing)",
    "data": "PAXGUSDT 1H 09/2020–12/2026",
    "trades": 335,
    "perYear": 54,
    "winRate": 38.8,
    "expectancyR": 0.157,
    "ci95": [
      0.022,
      0.297
    ],
    "avgWinR": 1.48,
    "maxDrawdownR": 11.1,
    "longestLosingStreak": 9,
    "medianRiskUsd": 29.16,
    "periods": [
      {
        "name": "2020–06/2024",
        "expectancyR": 0.015,
        "winRate": 33,
        "n": 188
      },
      {
        "name": "07/2024–2026",
        "expectancyR": 0.34,
        "winRate": 46.3,
        "n": 147
      }
    ],
    "tier": "proven"
  },
  "1d": {
    "label": "1D",
    "style": "Giữ lệnh dài hạn (vài tuần)",
    "data": "PAXGUSDT 1H 09/2020–12/2026",
    "trades": 59,
    "perYear": 10,
    "winRate": 45.8,
    "expectancyR": 0.384,
    "ci95": [
      -0.017,
      0.808
    ],
    "avgWinR": 1.62,
    "maxDrawdownR": 3.3,
    "longestLosingStreak": 5,
    "medianRiskUsd": 69.3,
    "periods": [
      {
        "name": "2020–06/2024",
        "expectancyR": 0.178,
        "winRate": 39.4,
        "n": 33
      },
      {
        "name": "07/2024–2026",
        "expectancyR": 0.646,
        "winRate": 53.8,
        "n": 26
      }
    ],
    "tier": "promising"
  }
});
