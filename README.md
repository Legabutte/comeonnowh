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
| **Global (cross-series)** | one gradient-boosted tree ensemble trained across **every series in the file at once** — the approach that won M5 |
| Combination | the five strongest methods, weighted by the variance of their out-of-sample errors and shrunk halfway to equal weighting |

### Cross-series learning

Every other method here sees one series. A global model sees the whole file: a
seasonal shape or a response to a level shift that shows up in twenty product
lines is learned twenty times over and applied to the one line where the
evidence was thin. This is what won the M5 competition, and the app already
holds the right input — every row of an uploaded table is a related series.

It is off by default and the sidebar says why: it needs at least four series
and enough history to build lagged features, and it adds ten to twenty seconds
because it retrains on every validation window. When the file cannot support
it, the control explains what is missing instead of hiding.

Three implementation choices carry the weight:

- **Targets are relative to a trailing level.** A regression tree predicts a
  constant within each leaf, so it can never extrapolate past the values it was
  trained on. Handed raw levels it would saturate the moment a trending series
  left its training range, and it could transfer nothing between a series
  measured in millions and one measured in dozens. Dividing by a trailing level
  makes the target scale-free and roughly stationary, so one model learns the
  *shape* of behaviour and applies it at any magnitude.
- **Direct multi-horizon, not recursive.** A row is (series, origin, horizon)
  and the horizon is itself a feature, so nothing the model produced is ever fed
  back to it as an observation. Measured against recursive prediction on a
  60-series panel this took the paired advantage over per-series models from
  −0.084 (t = −1.6) to −0.142 (t = −3.6).
- **The lag set adapts to the history.** Demanding a two-cycle lag on three
  years of monthly data leaves almost no usable rows, and the model then learns
  from a handful of feature-poor examples. Before this was fixed the global model
  measured *worse* than per-series methods (+0.75 MASE, t = +6.0); after, it
  measured better in every configuration tested.

It competes in the same ranking as everything else and only wins when it earns
it. On the bundled 40-line panel sample it takes the largest single weight in
the winning combination.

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

### The meta-learner

The forecast does not come from testing methods on your series and keeping the
winner. On a few dozen observations that test is close to a coin flip — measured
on real M4 data it was where the accuracy was being lost — so the decision is
made somewhere with enough data to make it: **across tens of thousands of other
series**.

This is **FFORMA** (Feature-based FORecast Model Averaging), the approach that
placed second in the M4 competition, implemented here end to end:

1. **Describe the shape.** 45 features are extracted from the series
   (`src/js/32-features.js`): trend and seasonal strength from an STL
   decomposition, spectral entropy, autocorrelation at several lags and on
   first, second and seasonal differences, unit-root statistics, Hurst
   exponent, nonlinearity, ARCH effects, stability and lumpiness over tiles,
   the fitted smoothing parameters, and seasonal phase. Every one is scale
   free — the same series in units and in millions produces an identical
   vector, and there is a test that says so.

2. **Ask a model trained across a corpus.** A gradient booster
   (`src/js/36-boost.js`) maps that vector to a weight vector over nine base
   methods. It is a Newton booster with a custom objective, because FFORMA's
   objective is not "predict each method's error" — it is: emit weights
   `w(x) = softmax(z(x))` and minimise the loss the resulting *combination*
   actually incurs,

   ```
   G(x) = Σ w_k(x) · L_k(x)          dG/dz_k = w_k · (L_k − G)
   ```

   The gradient reads as plainly as it looks: push weight towards any method
   beating the current blend, away from any that is not, in proportion to the
   weight it already holds. The model is trained on the quantity it is judged
   on rather than on a proxy for it.

3. **Combine.** The weights are floored and renormalised, so every method keeps
   a small share. A combination that has quietly collapsed into a selection is
   the failure this exists to prevent.

The weights ship inside the app as a generated file. There is no fetch, no API
and no training at forecast time — the page stays one self-contained download.
The corpus is the M4 competition's; **your data is never used to train
anything**, and the meta-learner has never seen it.

The page shows the blend it chose for your series, and every base method is
still scored on your own held-out windows, so you can see whether the
meta-learner was right this time and override it if it was not.

Training is reproducible from the repository:

```
sh train/build-all.sh        # fit the roster on ~24k M4 series, record what each scored
node train/train-fforma.js   # train the booster, emit src/js/38-fforma-model.js
```

Series used for training are recorded by id, and `test/m4-benchmark.js` excludes
every one of them — it refuses to run rather than quietly score the model on its
own training data.

### How the forecast is chosen

By **rolling-origin cross-validation**, not by in-sample fit. Each method is
re-fitted from scratch on a series of expanding training windows and asked to
forecast periods it has never seen. Ranking is by **MASE** — mean absolute error
divided by that of a naïve forecast on the same window, so *below 1 beats naïve*.
RMSSE, sMAPE, MAPE, AICc and BIC are all reported alongside. Where a simpler
method lands within 1.5% of the leader, the simpler one is preferred: a
difference that small is noise. When the history is too short for
cross-validation, ranking falls back to AICc and the page says so.

**The ranking's job is to report, not to name the answer.** Where the series is
long enough, the forecast comes from [the meta-learner](#the-meta-learner);
where it is not, or where a trained model is unavailable, the fallback is a
**trimmed combination** of the local leaders — highest and lowest dropped at
each step, so no single runaway member can carry the result, with a robust
anchor forced into the pool alongside the cross-validation leaders. Only when
neither combination can be formed does a single method become the answer.

That ordering is measured, not assumed. Picking one method by cross-validation
was where the accuracy was being lost: on a few dozen observations, validation
scores that differ by a few percent cannot be told apart, and the mistakes are
asymmetric — the method that wins the validation windows is usually the one
extrapolating the strongest trend, and when that trend fails to materialise the
loss is large. Details and numbers under
[How combination-over-selection was arrived at](#how-combination-over-selection-was-arrived-at).

The best individual method is still identified and named on the page, and any
method can be selected from the forecast tab. Intermittent demand is the one
exception, where a single Croston-family model is used rather than a
combination: those methods forecast a rate rather than a level, and averaging
one with methods that read the zeros as observations is a category error.

A Box–Cox transform is applied only on the fallback path. The meta-learner was
trained on untransformed series, and a transform changes the shape its features
describe, so a run it drives is untransformed throughout — training and
inference stay identical rather than nearly so. On real M4 data the transform
was worth 0.005 MASE, inside its own noise, so this costs nothing measurable.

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
node test/run-tests.js                          # 333 checks over the numerical core
node test/backtest.js                           # regression check against synthetic data
node test/m4-benchmark.js Quarterly 250 777     # the whole pipeline, on real held-out M4 series
node test/m4-metalearner.js Quarterly 3000 4242 # the meta-learner alone, at large sample
node build.js                                   # rebuild dist/forecast-studio.html from src/

sh train/build-all.sh                           # rebuild the training corpus from M4 (~1 hour)
node train/train-fforma.js                      # retrain, emitting src/js/38-fforma-model.js
```

### Measured accuracy on real competition data

Synthetic benchmarks grade their author's homework. The numbers that matter come
from the **M4 competition** — 100,000 real series, the standard benchmark in this
field — scored with the competition's own metrics against its own reference
method.

`test/m4-benchmark.js` implements M4's sMAPE, MASE and **OWA**, and its Naive2
reference (the 90% autocorrelation seasonality test, classical multiplicative
adjustment, then a naïve forecast with the seasonality put back). Naive2 scores
OWA 1.000 by construction, so every other number is read against it: **below 1
beats the benchmark.** The data is not vendored; the file header says where to
fetch it.

**Every series used to train the meta-learner is excluded.** Training series are
recorded by id and the benchmark refuses to run at all if it cannot identify
them. Scoring a meta-learner on its own training data is the easiest way to
produce a flattering number and the only way to guarantee a meaningless one.

8,000 held-out series:

| | Yearly (3,000) | Quarterly (3,000) | Monthly (2,000) |
|---|---|---|---|
| **Forecast Studio** | **0.834** | **0.867** | **0.882** |
| Theta | 0.846 | 0.892 | 0.900 |
| equal-weight roster | 0.865 | 0.887 | 0.913 |
| auto-ETS | 0.915 | 0.887 | 0.929 |
| Naive2 (reference) | 1.000 | 1.000 | 1.000 |

First on all three frequencies, 12–17% better than the benchmark. Paired per
series, against the strongest references:

| beaten reference | Yearly | Quarterly | Monthly |
|---|---|---|---|
| Theta | −0.012 (t = −1.5) | −0.025 (t = −5.9) | −0.018 (t = −2.6) |
| auto-ETS | −0.080 (t = −8.9) | −0.020 (t = −2.9) | −0.047 (t = −5.5) |
| equal-weight roster | −0.030 (t = −5.4) | −0.020 (t = −5.2) | −0.031 (t = −5.0) |

The last row is the one that justifies the whole meta-learner. An
**equal-weight combination of the same nine methods** is the honest null
hypothesis: if a good score came only from averaging, the features and the
booster would be ceremony around a mean. It does not. Learning the weights from
the shape of the series beats averaging the identical roster on every frequency,
each at t < −4.9. Combining helps; *learning what to combine* helps measurably
more.

**Two caveats, on the record.** Naive2 is recomputed on each sample, so these
figures are not directly comparable to published full-corpus leaderboard
numbers. And this is a faithful implementation of the method that placed second
in M4, not a reproduction of its published score: it is trained on roughly a
quarter of the corpus, with a nine-method roster and hand-chosen
hyperparameters, where the original used the full corpus and tuned its own. It
sits comfortably above the competition's combination benchmark and below its
winners.

`test/m4-metalearner.js` produces the large-sample tables above. It scores the
meta-learner directly rather than the whole pipeline, which is the same
measurement an order of magnitude cheaper — and not by assumption: on the
full-pipeline runs the meta-learner won every single series, so the two rows
agree to four decimals.

### How combination-over-selection was arrived at

Scored against M4 for the first time, the pipeline came in **15% worse than
Naive2** on one sample while its own Theta component was 2% better. Per-series
diagnosis over 700 series found:

- the roster was fine — the best available candidate averaged MASE **0.71**
  where the pipeline delivered **1.31**;
- the median case was fine — it beat Theta on roughly half the series;
- the entire aggregate loss came from about **6% of series** where
  cross-validation picked a trend-extrapolating model that then overshot
  (MASE 6.30 against Theta's 1.10 on one series). Fifteen series out of 250
  accounted for 124% of the gap.

Two hypotheses were tested and rejected. The parsimony rule and the Box–Cox
transform are both innocent — all four ablation variants sat within 0.02 MASE of
each other. Clamping forecasts to the series' own historical travel does
essentially nothing, because the failures are genuine directional errors rather
than numerical runaways.

What survived is that **selection itself was the defect**, and the fix is the
M4 competition's own headline finding. The changes, each measured:

| change | why |
|---|---|
| combination is the default output | every combination rule tested beat single-winner selection on every sample |
| trimmed mean, not weighted mean | a weighted mean has breakdown point zero — one runaway member carries the result, which is precisely the observed failure |
| a robust anchor forced into the pool | the top of a short-sample CV ranking is systematically biased towards trend extrapolation; Theta's halved drift is the counterweight |
| intermittent demand exempted | Croston forecasts a rate, not a level; averaging it with methods that treat the zeros as observations is a category error |

On the three development samples this moved OWA from 0.984 → 0.948, 0.850 →
0.828 and 0.890 → 0.869.

### Synthetic backtest

`test/backtest.js` is a regression check, not evidence of accuracy — the real
evidence is the M4 table above.
It fits the pipeline on a training history and scores it against a tail it never
saw, against three references fitted on exactly the same training data. Six
worlds — quarterly infrastructure revenue, monthly retail, damped growth, a
business cycle on top of seasonality, a near-random-walk price index and a slow
linear trend — at 16 replications each:

| | MASE |
|---|---|
| **Forecast Studio** | **1.119** |
| seasonal naïve benchmark | 1.627 |

Paired per replication, significantly better than auto-ARIMA alone
(−0.238 ± 0.054, t = −4.4) and than always using the best AICc-selected ETS
(−0.053 ± 0.023, t = −2.31) — which is the point of the layer: match or beat the
best single method without knowing in advance which one it will be.

Interval coverage across the same runs: **83.6% for the nominal 80% band, 94.9%
for the nominal 95% band** — calibration only ever widens, so erring wide is the
intended behaviour.

### Why there is no neural model in the roster

M4 was won by a neural method, so one was built: a two-hidden-layer network
trained by Adam on exactly the same feature rows the booster uses, so the two
could be compared like for like. It is in `src/js/35-gbm.js` and covered by
tests.

It is not in the default roster, because it was measured and it lost:

| panel | per-series best | global GBM | global NN |
|---|---|---|---|
| 20 series × 48 | 1.071 | **0.877** | 1.101 |
| 40 series × 48 | 1.071 | **0.876** | 1.082 |
| 40 series × 72 | 0.870 | **0.817** | 1.579 |

Raising the row budget until both were slow enough to be impractical, the
network won one configuration (40 series) and lost the two larger ones, at two
to three times the runtime. That is not a reliable gain, and shipping it as a
default would trade measured accuracy for the appearance of sophistication.

The reason is not that the architecture is wrong, it is the data. M4's neural
winner trained across roughly a hundred thousand series; a spreadsheet holds
tens or hundreds. Gradient boosting is simply the better estimator at this
sample size, which is also why M5 — a competition on real retail panels rather
than a hundred thousand assorted series — went the way it did.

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
src/js/30-stats.js     tests, loess, STL/MSTL, outliers, period detection
src/js/35-gbm.js       gradient-boosted trees and a small neural regressor
src/js/40-models.js    every forecasting method, including the global learner
src/js/45-hierarchy.js hierarchy detection and MinT reconciliation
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
- Cross-series learning needs a real panel. With four to ten series there is
  very little to pool and the global model rarely wins; with dozens it regularly
  does. It is disabled, with an explanation, when the file cannot support it.
- Box-Cox λ is restricted to [0, 2]. A negative λ puts an asymptote in the
  back-transform — the inverse is (λ·v + 1)^(1/λ), which runs to infinity as v
  approaches −1/λ — and a forecast drifting near it returns an astronomical
  number rather than a wrong one. The restriction keeps the log and every power
  transform business data needs while removing the failure mode.
- A final plausibility guard rejects any forecast more than twenty historical
  ranges beyond the observed data. Nothing correct is ever near that bound; it
  exists so a numerical failure in any model surfaces as a clamped value rather
  than as a confident absurdity.
- TBATS is not implemented. MSTL covers most of what it is used for; the gap is
  non-integer seasonal periods.
- Long daily histories are the slow case: about 11 seconds for 1000 observations
  with two seasonal periods, against 1–2 seconds for typical monthly or
  quarterly business data. Bagging is skipped past 400 observations, where its
  value has fallen and its cost has risen.
