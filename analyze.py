#!/usr/bin/env python3
"""Descriptive analysis for the 3D pointing pilot.

Usage:
  python3 analyze.py path/to/csv_or_folder [more.csv ...]

If given a folder, all pointing_*.csv files inside are loaded.
Writes analysis-summary.csv and, if matplotlib is available,
analysis-error-by-block.png in the current directory.
"""

from __future__ import annotations

import csv
import math
import sys
from collections import defaultdict
from pathlib import Path


def mean(xs):
    return sum(xs) / len(xs) if xs else float("nan")


def sd(xs):
    if len(xs) < 2:
        return float("nan")
    m = mean(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def ci95(xs):
    if len(xs) < 2:
        return float("nan")
    return 1.96 * sd(xs) / math.sqrt(len(xs))


def load_tables(paths):
    rows = []
    files = []
    for raw in paths:
        p = Path(raw)
        if p.is_dir():
            files.extend(sorted(p.glob("pointing_*.csv")))
        else:
            files.append(p)
    if not files:
        raise SystemExit("No CSV files found.")
    for f in files:
        with f.open(newline="", encoding="utf-8") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                rec = dict(row)
                rec["_file"] = str(f)
                for key in (
                    "block",
                    "trial",
                    "target_id",
                    "hit",
                    "movement_time_ms",
                ):
                    rec[key] = int(float(rec[key]))
                for key in (
                    "width",
                    "amplitude",
                    "id_bits",
                    "endpoint_error",
                    "path_length",
                    "path_efficiency",
                    "max_deviation",
                    "mean_deviation",
                ):
                    if rec.get(key) not in (None, ""):
                        rec[key] = float(rec[key])
                rows.append(rec)
    return rows


def participant_phase_means(rows, last_acq_blocks=2):
    """One mean per participant x phase, for mixed/descriptive analysis.

    Late acquisition is the last two blocks (9 trials each, one width per
    block, so both widths). Retention is both 9-trial width blocks.
    """
    grouped = defaultdict(list)
    acq_blocks = defaultdict(int)
    for r in rows:
        if r["phase"] == "acquisition":
            acq_blocks[r["participant_id"]] = max(acq_blocks[r["participant_id"]], r["block"])

    for r in rows:
        if r["phase"] == "practice":
            continue
        if r["phase"] == "acquisition":
            cutoff = acq_blocks[r["participant_id"]] - last_acq_blocks + 1
            if r["block"] < cutoff:
                continue
            phase = "late_acquisition"
        elif r["phase"] == "retention":
            phase = "retention"
        else:
            continue
        key = (r["participant_id"], r["condition"], phase)
        grouped[key].append(r)

    out = []
    for (pid, cond, phase), items in sorted(grouped.items()):
        row = {
            "participant_id": pid,
            "condition": cond,
            "phase": phase,
            "n_trials": len(items),
            "endpoint_error": mean([x["endpoint_error"] for x in items]),
            "movement_time_ms": mean([x["movement_time_ms"] for x in items]),
            "path_efficiency": mean([x["path_efficiency"] for x in items]),
            "hit_rate": mean([x["hit"] for x in items]),
        }
        if items and isinstance(items[0].get("max_deviation"), (int, float)):
            row["max_deviation"] = mean([x["max_deviation"] for x in items])
            row["mean_deviation"] = mean([x["mean_deviation"] for x in items])
        out.append(row)
    return out


def block_series(rows):
    """Participant means per visible block index (acq 1..4 of 9 trials, ret as 5+)."""
    series = defaultdict(list)
    for r in rows:
        if r["phase"] == "practice":
            continue
        if r["phase"] == "acquisition":
            vis = r["block"]
        elif r["phase"] == "retention":
            vis = 4 + r["block"]
        else:
            continue
        series[(r["participant_id"], r["condition"], vis, r["phase"])].append(r)

    out = []
    for (pid, cond, vis, phase), items in sorted(series.items()):
        out.append(
            {
                "participant_id": pid,
                "condition": cond,
                "visual_block": vis,
                "phase": phase,
                "endpoint_error": mean([x["endpoint_error"] for x in items]),
                "path_efficiency": mean([x["path_efficiency"] for x in items]),
                "movement_time_ms": mean([x["movement_time_ms"] for x in items]),
                "hit_rate": mean([x["hit"] for x in items]),
            }
        )
    return out


def summarize_cells(phase_rows, metric):
    cells = defaultdict(list)
    for r in phase_rows:
        cells[(r["condition"], r["phase"])].append(r[metric])
    lines = []
    for key in sorted(cells):
        xs = cells[key]
        lines.append(
            {
                "condition": key[0],
                "phase": key[1],
                "metric": metric,
                "n": len(xs),
                "mean": mean(xs),
                "sd": sd(xs),
                "ci95": ci95(xs),
            }
        )
    return lines


def try_lmm(phase_rows):
    try:
        import pandas as pd
        import statsmodels.formula.api as smf
    except ImportError:
        return "statsmodels/pandas not installed; skipped mixed model."

    df = pd.DataFrame(phase_rows)
    if df["participant_id"].nunique() < 4:
        return "Not enough participants for a mixed model (need at least 4)."
    try:
        model = smf.mixedlm(
            "endpoint_error ~ C(condition) * C(phase)",
            df,
            groups=df["participant_id"],
        )
        fit = model.fit()
        return str(fit.summary())
    except Exception as exc:  # noqa: BLE001
        return f"Mixed model failed: {exc}"


def plot_error(block_rows, outfile):
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        return False

    by = defaultdict(list)
    for r in block_rows:
        by[(r["condition"], r["visual_block"])].append(r["endpoint_error"])

    plt.figure(figsize=(7.2, 4.0))
    for cond, label, color in (
        ("trail", "Trail", "#d4a017"),
        ("no-trail", "No Trail", "#3b6fa0"),
    ):
        blocks = sorted({b for (c, b) in by if c == cond})
        xs, ys, err = [], [], []
        for b in blocks:
            xs.append(b)
            vals = by[(cond, b)]
            ys.append(mean(vals))
            err.append(ci95(vals) if len(vals) >= 2 else 0)
        plt.errorbar(xs, ys, yerr=err, marker="o", label=label, color=color, capsize=3)

    plt.axvline(4.5, color="#888", linestyle="--", linewidth=1, label="Retention starts")
    plt.xlabel("Block (1-4 acquisition of 9 trials, then retention)")
    plt.ylabel("Mean endpoint error (m)")
    plt.title("Descriptive pilot data (95% CI across participants)")
    plt.legend(frameon=False)
    plt.tight_layout()
    plt.savefig(outfile, dpi=160)
    plt.close()
    return True


def write_csv(path, rows):
    if not rows:
        return
    with Path(path).open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        for r in rows:
            out = {}
            for k, v in r.items():
                if isinstance(v, float):
                    out[k] = f"{v:.5f}"
                else:
                    out[k] = v
            w.writerow(out)


def main(argv):
    paths = argv[1:] or ["."]
    rows = load_tables(paths)
    people = sorted({r["participant_id"] for r in rows})
    print(f"Loaded {len(rows)} trials from {len(people)} participant(s): {', '.join(people)}")

    phase_rows = participant_phase_means(rows)
    block_rows = block_series(rows)
    summary = []
    metrics = ["endpoint_error", "movement_time_ms", "path_efficiency", "hit_rate"]
    if phase_rows and "max_deviation" in phase_rows[0]:
        metrics.extend(["max_deviation", "mean_deviation"])
    for metric in metrics:
        summary.extend(summarize_cells(phase_rows, metric))

    write_csv("analysis-phase-means.csv", phase_rows)
    write_csv("analysis-summary.csv", summary)

    print("\nGroup x phase means:")
    for row in summary:
        print(
            f"  {row['condition']:8} {row['phase']:18} {row['metric']:18} "
            f"n={row['n']}  mean={row['mean']:.4f}  CI95=±{row['ci95']:.4f}"
        )

    print("\n" + try_lmm(phase_rows))
    fig = "analysis-error-by-block.png"
    if plot_error(block_rows, fig):
        print(f"Wrote {fig}")
    else:
        print("matplotlib not installed; skipped plot.")
    print("Wrote analysis-phase-means.csv and analysis-summary.csv")


if __name__ == "__main__":
    main(sys.argv)
