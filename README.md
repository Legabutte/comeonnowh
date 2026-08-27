# Forecast Studio

Statistical analysis and automatic forecasting for time-series data, in one
self-contained web page. No install, no server, no network access, no
dependencies — the statistics, the spreadsheet reader and the charts are all
implemented from scratch.

**To use it: open `dist/forecast-studio.html` in any modern browser.**
It is one file — no build step, no server, and it never contacts the network.

---

## What it does

1. **Load data.** Paste a block of cells straight from a spreadsheet (Ctrl-V
   anywhere on the page works), drop in an `.xlsx`/`.csv`/`.tsv` file, or load
   the bundled sample.
2. **Read the analysis.** This happens immediately, before any forecasting: a
   written statistical review of the series plus the measurements behind it.
3. **Generate a forecast.** Every applicable method is fitted, validated on
   rolling out-of-sample windows, ranked, and the best performer is used. The
   horizon is adjustable, and any other method can be substituted by hand.
4. **Reconcile a hierarchy**, when the file contains one. If one series is the
   sum of others — segments and a group total — every series is forecast on its
   own and the set is then projected onto the space where the sums hold.

### Reading the data

Periods run across the columns and each row is one series, as specified. The
layout is *detected* rather than assumed, so the file does not have to look the
same every time:

- title/blank rows above the header are skipped, and the header row is found by
  scoring each candidate row on how well its cells read as time periods;
- leading text columns are treated as series labels, however many there are;
- both orientations are tried, keeping whichever yields the longer time axis, so
  a transposed sheet still works — and the layout can be overridden by hand on
  the **Data** tab;
- **the seasonal period is found in the values when the headers don't carry a
  calendar.** Columns headed `1, 2, 3 …` are common, and treating them as
  aperiodic disqualifies every seasonal method and yields a flat line. The
  detrended series is scored at every feasible period and the fundamental is
  preferred over its harmonics, so a quarterly series reads as 4 rather than 8
  or 12. Where the headers *do* say the data is annual, that is respected;
- columns running newest-to-oldest are flipped back into chronological order;
- period labels are understood in many forms — `2020-03`, `Q3 2021`, `2021Q3`,
  `FY18 Q1`, `Q1 FY18`, `H1 2020`, `1H20`, `Jan-20`, `March 2020`, `2019`,
  `2020-W05`, `15/03/2024`, bare month names, plain period numbers — and dates
  read from workbook cells are relabelled to the detected frequency (`Q1 2019`,
  not `2019-01-01`);
- numbers are coerced tolerantly but never loosely: `1,234.56` and `1.234,56`
  both parse, as do `$1,000`, `(1,200)` for negatives, `12%`, `EUR`/`USD` codes
  and spaced grouping — while a label like `FY15 Q1` or `Q3 2021` is *never*
  read as a number, which is what previously let header rows pass as data;
- `.` versus `,` as the decimal mark is decided once for the whole table from the
  cells that are unambiguous, so a lone `1.200` is read the same way as its
  neighbours instead of cell by cell;
- the seasonal frequency is inferred from the spacing of the dates, and can be
  overridden;
- gaps are interpolated, leading/trailing blanks trimmed, and both are reported.

### The analysis

A written review — trend, seasonality, persistence, variability, anomalies,
regime changes, forecastability — with every claim backed by a stated test
statistic, plus:

| | |
|---|---|
| **Descriptive** | mean, median, SD, CV, quartiles, IQR, skewness, excess kurtosis, range, CAGR, period-on-period growth and its volatility |
| **Trend** | OLS slope with its t-test, Mann–Kendall, Theil–Sen slope, STL trend strength |
| **Seasonality** | STL decomposition and seasonal strength, classical seasonal indices (additive or multiplicative), ACF at the seasonal lag |
| **Dynamics** | ACF and PACF with significance bands, Ljung–Box |
| **Stationarity** | Augmented Dickey–Fuller, KPSS, required regular and seasonal differences |
| **Distribution** | Jarque–Bera, Breusch–Pagan-style variance-trend test |
| **Anomalies** | robust MAD outlier screen on the STL remainder, supremum-Chow structural-break scan, maximum drawdown |
| **Demand pattern** | Syntetos–Boylan classification (smooth / intermittent / erratic / lumpy) via ADI and CV² |
| **Transformation** | Guerrero's method for a variance-stabilising Box–Cox λ |

### The methods

| Family | Methods |
|---|---|
| Benchmarks | mean, naïve, seasonal naïve, drift, moving average |
| Exponential smoothing | full ETS innovations state-space family (additive and multiplicative error, none/additive/damped trend, none/additive/multiplicative season), specification chosen by AICc; SES, Holt, damped trend and Holt–Winters also listed by name; **bagged ETS** — Box–Cox, STL and a moving-block bootstrap of the remainder, averaged over replicates |
| ARIMA | ARIMA/SARIMA estimated by conditional sum of squares with stationarity and invertibility enforced through the Jones transform; orders found by Hyndman–Khandakar stepwise search after unit-root and seasonal-strength tests fix *d* and *D* |
| Theta | **optimised Theta** (θ estimated jointly with α) and the classic θ = 2 form, both seasonally adjusted |
| Regression | linear and quadratic trend with seasonal dummies; dynamic harmonic (Fourier) regression with the number of harmonics chosen by AICc |
| Decomposition | STL + ETS, STL + ARIMA, and **MSTL + ETS / MSTL + ARIMA** for series carrying two rhythms at once |
| Intermittent demand | Croston, Syntetos–Boylan approximation, TSB |
| Combination | the five strongest methods, weighted by the variance of their out-of-sample errors and shrunk halfway to equal weighting |

### Multiple seasonality

Daily data usually carries a weekly rhythm *and* a yearly one; hourly data
carries a daily and a weekly one. A single STL can only hold one of them, so
each component is extracted in turn against the series with the others already
removed (MSTL). The period set comes from the calendar — daily → 7 and 365,
hourly → 24 and 168 — and any period the history is too short to estimate is
dropped. Where the headers carry no calendar the periods are searched for
instead, with one guard: a period that is a multiple of one already found (168
contains 24) can represent it entirely, so the pair is not identifiable and only
one is reported.

### Hierarchical reconciliation

When one series in the file is the sum of others, forecasting them
independently leaves the components not adding up to the total — each came from
a different model fitted against different noise. The two usual shortcuts are
both lossy: forecasting only the total and apportioning it downwards discards
what the components know, and summing the components discards what the total
knows.

Reconciliation does it properly. Every series is forecast on its own, and the
whole set is projected onto the space where the sums hold, weighted by how
reliable each base forecast has proven — **MinT** (Wickramasuriya,
Athanasopoulos & Hyndman), with the error covariance shrunk towards its diagonal
because inverting a badly estimated covariance is what makes MinT unstable in
practice. The total is found numerically, not by its name, so a column called
"Total" that isn't one will not be treated as one, and a total that is called
something else still will be.

That the weighting matters is not a detail. Over 400 Monte Carlo replications:

| reconciliation | mean absolute error | vs. unreconciled |
|---|---|---|
| none | 3.808% | — |
| OLS (unweighted) | 4.182% | **+0.375pp, worse** (t = +15.7) |
| WLS / MinT | 3.452% | **−0.355pp, better** (t = −23.8, better in 369/400) |

Unweighted reconciliation makes accuracy *worse*, because it treats a reliable
group forecast and a noisy segment forecast as equally informative. MinT is the
default here for that reason.

### How the winner is chosen

By **rolling-origin cross-validation**, not by in-sample fit. Each method is
re-fitted from scratch on a series of expanding training windows and asked to
forecast periods it has never seen. Ranking is by **MASE** — mean absolute error
divided by that of a naïve forecast on the same window, so *below 1 beats naïve*.
RMSSE, sMAPE, MAPE, AICc and BIC are all reported alongside.

Where a simpler method lands within 1.5% of the leader, the simpler one is
preferred: a difference that small is noise. When the history is too short for
cross-validation, ranking falls back to AICc and the page says so.

**Prediction intervals** start from simulation for exponential smoothing
(bootstrapping the fitted innovations), ψ-weights for ARIMA, the regression
prediction variance for the regression models, and a within/between-model
variance split for the combination — and are then **calibrated against the
errors the chosen method actually made on the held-out windows**.

That last step matters. Textbook intervals condition on the fitted parameters as
though they were the truth, say nothing about the model having been chosen from
twenty candidates on the same data, and assume Gaussian tails. Measured against
held-out data the variance is usually about right while the tails are not, so
scaling the variance barely moves coverage — the quantile is what needs
calibrating. The standardised out-of-sample errors are therefore read as an
empirical quantile (split conformal, with the finite-sample order-statistic
correction), and calibration only ever widens: evidence that a band is too wide
is far more likely to be a thin-sample artefact than a real finding.

Under a Box–Cox transform, interval bounds map back exactly and the point
forecast carries a bias correction so it remains a mean rather than a median.

**Residual diagnostics** then check whether the chosen model actually worked:
Ljung–Box, bias, normality and variance stability, each with a plain-language
verdict, plus residual plots, a histogram against a normal curve, and a Q–Q plot.

Everything — the forecast, the leaderboard, the analysis and the cleaned series —
exports to CSV. Where a host mediates file saving, that route is used; otherwise
the page writes the file directly. Either way the confirmation carries a
copy-to-clipboard fallback, so export is never a dead button.

---

## Development

```
node test/run-tests.js   # 265 checks over the numerical core
node test/backtest.js    # accuracy against held-out data (REPS=32 for a tighter estimate)
node build.js            # rebuild dist/forecast-studio.html from src/
```

### Measured accuracy

`test/backtest.js` fits the pipeline on a training history and scores it against
a tail it never saw, against three references fitted on exactly the same
training data. Six synthetic worlds — quarterly infrastructure revenue, monthly
retail, damped growth, a series with a business cycle on top of its seasonality,
a near-random-walk price index and a slow linear trend — at 16 replications each:

| | MASE |
|---|---|
| **Forecast Studio** | **1.130** |
| seasonal naïve benchmark | 1.627 |

31% better than the benchmark. Paired per replication, it is significantly
better than auto-ARIMA alone (−0.227 ± 0.055, t = −4.2) and ahead of always
using the best AICc-selected ETS (−0.043 ± 0.036) — which is the point of a
selection layer: match or beat the best single method without knowing in advance
which one it will be.

Interval coverage across the same runs: **82.1% for the nominal 80% band, 94.3%
for the nominal 95% band.** Before calibration these were 77.1% and 91.3%.

### What was measured and rejected

Not everything tried survived. Combination weighting was compared against
equal weights over 30 paired runs: shrunk, inverse-MSE and fully optimal
weights were all *directionally* better but none was statistically
distinguishable (|t| < 0.6). That is the forecast combination puzzle — equal
weights really are hard to beat. Five members with weights shrunk halfway to
equal is kept because it was better in 7 of 9 non-tied runs and shrinkage bounds
the downside, not because the evidence is strong. Unweighted (OLS)
reconciliation was measured and **rejected**: it makes accuracy worse.

`src/index.html` loads the modules separately for development; `build.js` inlines
them into the single distributable file. Both behave identically.

```
src/js/00-core.js      numerics: distributions, linear algebra, optimiser
src/js/10-xlsx.js      DEFLATE, ZIP and SpreadsheetML reader
src/js/20-data.js      parsing, layout detection, period/frequency inference
src/js/30-stats.js     tests, loess, STL, outliers, demand classification
src/js/40-models.js    every forecasting method
src/js/50-select.js    metrics, cross-validation, ranking, combination
src/js/60-insights.js  the written analysis and residual verdicts
src/js/70-charts.js    SVG chart engine
src/js/80-app.js       application shell
```

The test suite checks distribution functions against closed-form values,
round-trips DEFLATE against zlib, recovers known AR and seasonal parameters from
simulated data, and verifies end-to-end forecast accuracy against synthetic
ground truth. Several behaviours are calibrated by Monte Carlo rather than
asserted by eye — the outlier screen's false-positive rate and detection power,
the STL remainder's shape, and the differencing rule's behaviour on integrated
versus stationary processes.

## Notes and limits

- ARIMA is estimated by conditional sum of squares rather than exact maximum
  likelihood. This is the standard fast path and is accurate for series of the
  length this tool targets, but coefficients can differ slightly from an exact-ML
  implementation on very short or near-non-invertible series.
- For speed, the ETS specification and the ARIMA orders are selected once on the
  full sample; only the coefficients are re-estimated inside each validation
  window. This is common practice and keeps the comparison tractable in a
  browser, but it makes those two entries mildly optimistic relative to the
  methods with no selection step.
- Multiplicative trend ETS forms are excluded, as in most implementations — they
  are rarely selected and extrapolate unstably.
- Prediction intervals assume the pattern in the history continues. They cannot
  price in a structural change that has not happened yet; where a structural
  break *is* detected in the history, the analysis says so and suggests
  re-running on the post-break periods.
- Calibrated coverage is close to nominal but not exact — measured at 93.2%
  against a nominal 95%. The residual gap is model misspecification, not
  interval arithmetic: on the backtest world where a business cycle sits on top
  of the seasonality, no method in the roster captures the cycle, and the
  calibration widens the band without being able to fix the shape.
- Period detection needs about three cycles before it is reliable. On 24 monthly
  observations it will find 6 rather than 12, because a period of 12 leaves too
  few observations per phase to estimate. Set the period manually when you know
  it — the control is right there in the sidebar.
- **This is a univariate tool, and that is its real ceiling.** The frontier of
  forecasting accuracy on large panels belongs to global models that learn
  across many related series at once — gradient-boosted trees of the kind that
  won M5, and neural architectures of the kind that won M4. They need a panel of
  related histories and a training step, neither of which fits a single-file
  browser tool that forecasts the series in front of it. Within univariate
  statistical forecasting the roster here is at the frontier; against a
  well-tuned global model on a large panel it is not, and no amount of work
  inside this architecture would change that.
- TBATS is not implemented. MSTL covers most of what it is used for; the gap is
  non-integer seasonal periods.
- Long daily histories are the slow case: about 11 seconds for 1000 observations
  with two seasonal periods, against 1–2 seconds for typical monthly or
  quarterly business data. Bagging is skipped past 400 observations, where its
  value has fallen and its cost has risen.
