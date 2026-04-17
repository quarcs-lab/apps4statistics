/*
 * GDP per capita time series for the log-transformations dashboard.
 *
 * Source: Maddison Project Database 2020 (Bolt, Jutta and Jan Luiten van Zanden,
 *   "Maddison style estimates of the evolution of the world economy. A new 2020
 *   update", University of Groningen, https://www.rug.nl/ggdc/historicaldevelopment/maddison/).
 *
 * Units: real GDP per capita in 2011 US dollars (PPP-adjusted, "cgdppc"
 *   variable from MPD 2020).
 *
 * Resolution: roughly decadal, 1820-2020, with extra points around major
 *   inflections (WWI, Great Depression, WWII, 1973 oil shock, GFC). Values are
 *   rounded for legibility; the shape of each series is what matters
 *   pedagogically. Verify against the published MPD if you need exact figures.
 *
 * Three countries selected to illustrate three different long-run growth
 *   patterns:
 *     USA       - canonical "hockey stick" with a remarkably stable long-run
 *                 log-linear trend (~1.8%/yr).
 *     Argentina - early-20th-century leader that visibly diverged downward;
 *                 the slope on log-scale is far from constant.
 *     Japan     - dramatic post-WWII catch-up that flattens after 1990.
 */
window.GDP_DATA = {
  years: [
    1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890, 1900, 1910,
    1913, 1920, 1929, 1933, 1939, 1945, 1950, 1960, 1970, 1973,
    1980, 1990, 2000, 2008, 2010, 2015, 2020
  ],
  series: {
    USA: [
       2080,  2290,  2470,  2890,  3330,  3735,  5040,  6175,  7000,  8500,
       9000,  9300, 11200,  8500, 10500, 16800, 15240, 18000, 23200, 25600,
      28330, 35710, 45890, 50000, 49270, 53000, 54800
    ],
    Argentina: [
       1300,  1300,  1400,  1500,  1700,  1900,  2300,  3500,  4300,  6000,
       6260,  5700,  7000,  5500,  6500,  6500,  8200,  9300, 11800, 12600,
      13500, 10800, 14000, 18800, 18400, 18900, 17000
    ],
    Japan: [
        960,   970,   980,  1000,  1050,  1100,  1300,  1500,  1700,  2000,
       2150,  2700,  3200,  3400,  4900,  1900,  2400,  5500, 13400, 16000,
      19300, 28800, 30500, 33500, 34200, 36000, 37700
    ]
  }
};
