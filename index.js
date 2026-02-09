import fs from "fs";
import path from "path";
import csv from "csv-parser";
import { write } from "fast-csv";
import { glob } from "glob";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---------------- CONFIG ----------------
const INPUT_DIR = path.join(__dirname, "input");
const OUTPUT_DIR = path.join(__dirname, "output");

const START_YEAR = 1991;
const END_YEAR = 2020;

const MISSING = -999;
// ---------------------------------------



async function computeStationStartYear() {
  const stationYears = {};

  const files = await glob(`${INPUT_DIR}/*.csv`);

  for (const filePath of files) {
    const station = path.basename(filePath, ".csv");

    await new Promise((resolve, reject) => {
      fs.createReadStream(filePath)
        .pipe(csv())
        .on("data", (row) => {
          const year = Number(row.YEAR);
          if (Number.isNaN(year)) return;

          if (!stationYears[station]) {
            stationYears[station] = {
              start_year: year,
              end_year: year,
            };
          } else {
            stationYears[station].start_year = Math.min(
              stationYears[station].start_year,
              year
            );
            stationYears[station].end_year = Math.max(
              stationYears[station].end_year,
              year
            );
          }
        })
        .on("end", resolve)
        .on("error", reject);
    });
  }

  // ---- Build output rows ----
  const rows = Object.entries(stationYears)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([station, years]) => ({
      station_name: station,
      start_year: years.start_year,
      end_year: years.end_year,
    }));

  const outputFile = path.join(__dirname, "output", "station_start_year.csv");
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });

  await new Promise((resolve, reject) => {
    write(rows, { headers: true })
      .pipe(fs.createWriteStream(outputFile))
      .on("finish", resolve)
      .on("error", reject);
  });

  console.log("Station starting-year CSV created:", outputFile);

  return;
}

async function computeMonthly() {
  const OUTPUT_FILE = path.join(OUTPUT_DIR, "monthly.csv");
  const MISSING_DATA_THRESHOLD = 3; // 3 days

  /**
   * data[station][year][month] = {
   *   rainfall: { sum, missingCount },
   *   tmax: { sum, count, missingCount },
   *   tmin: { sum, count, missingCount }
   * }
   */
  const data = {};

  const files = await glob(`${INPUT_DIR}/*.csv`);

  for (const filePath of files) {
    const station = path.basename(filePath, ".csv");

    await new Promise((resolve, reject) => {
      fs.createReadStream(filePath)
        .pipe(csv())
        .on("data", (row) => {
          const year = Number(row.YEAR);
          const month = Number(row.MONTH);

          // ---- Period filter ----
          if (year < START_YEAR || year > END_YEAR) return;

          if (
            Number.isNaN(year) ||
            Number.isNaN(month) ||
            month < 1 ||
            month > 12
          ) {
            return;
          }

          const rainfall = Number(row.RAINFALL);
          const tmax = Number(row.TMAX);
          const tmin = Number(row.TMIN);

          if (!data[station]) data[station] = {};
          if (!data[station][year]) data[station][year] = {};
          if (!data[station][year][month]) {
            data[station][year][month] = {
              rainfall: { sum: 0, missingCount: 0 },
              tmax: { sum: 0, count: 0, missingCount: 0 },
              tmin: { sum: 0, count: 0, missingCount: 0 },
            };
          }

          const record = data[station][year][month];

          // ---- Rainfall (monthly sum) ----
          if (rainfall === MISSING || rainfall < 0) {
            record.rainfall.missingCount++;
          } else {
            record.rainfall.sum += rainfall;
          }

          // ---- Tmax (monthly mean) ----
          if (tmax === MISSING) {
            record.tmax.missingCount++;
          } else {
            record.tmax.sum += tmax;
            record.tmax.count++;
          }

          // ---- Tmin (monthly mean) ----
          if (tmin === MISSING) {
            record.tmin.missingCount++;
          } else {
            record.tmin.sum += tmin;
            record.tmin.count++;
          }
        })
        .on("end", resolve)
        .on("error", reject);
    });
  }

  // ---------------- BUILD OUTPUT ----------------
  const rows = [];

  for (const station in data) {
    for (const year in data[station]) {
      for (const month in data[station][year]) {
        const r = data[station][year][month];

        const rainfall =
          r.rainfall.missingCount > MISSING_DATA_THRESHOLD
            ? MISSING
            : r.rainfall.sum;

        const tmax =
          r.tmax.missingCount > MISSING_DATA_THRESHOLD || r.tmax.count === 0
            ? MISSING
            : r.tmax.sum / r.tmax.count;

        const tmin =
          r.tmin.missingCount > MISSING_DATA_THRESHOLD || r.tmin.count === 0
            ? MISSING
            : r.tmin.sum / r.tmin.count;

        rows.push({
          station_name: station,
          year: Number(year),
          month: Number(month),
          total_rainfall,
          mean_tmax,
          mean_tmin,
        });
      }
    }
  }

  // ---------------- SORT OUTPUT ----------------
  rows.sort(
    (a, b) =>
      a.station_name.localeCompare(b.station_name) ||
      a.year - b.year ||
      a.month - b.month
  );

  // ---------------- WRITE CSV ----------------
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });

  await new Promise((resolve, reject) => {
    write(rows, { headers: true })
      .pipe(fs.createWriteStream(OUTPUT_FILE))
      .on("finish", resolve)
      .on("error", reject);
  });

  console.log("Monthly climatology CSV created:", OUTPUT_FILE);
}

async function computeAnnual() {
  const MONTHLY_FILE = path.join(OUTPUT_DIR, "monthly.csv");

  const ANNUAL_OUT = path.join(OUTPUT_DIR, "annual_normals.csv");
  const MONTHLY_OUT = path.join(OUTPUT_DIR, "monthly_normals.csv");

  // ---------------- CONTAINERS ----------------
  const annualData = {};
  const monthlyData = {};

  await new Promise((resolve, reject) => {
    fs.createReadStream(MONTHLY_FILE)
      .pipe(csv())
      .on("data", (row) => {
        const station = row.station_name;
        const year = Number(row.year);
        const month = Number(row.month);

        if (year < START_YEAR || year > END_YEAR) return;

        const rainfall = Number(row.rainfall);
        const tmax = Number(row.tmax);
        const tmin = Number(row.tmin);

        // -------- Station-year --------
        if (!annualData[station]) annualData[station] = {};
        if (!annualData[station][year]) {
          annualData[station][year] = {
            rainfallSum: 0,
            rainfallCount: 0,
            rainfallNormal: 0,
            rainfallAnomaly: 0,
            rainfallPerAnomaly: 0,
            tmaxSum: 0,
            tmaxCount: 0,
            tmaxNormal: 0,
            tmaxAnomaly: 0,
            tmaxPerAnomaly: 0,
            tminSum: 0,
            tminCount: 0,
            tminNormal: 0,
            tminAnomaly: 0,
            tminPerAnomaly: 0,
          };
        }

        if (rainfall !== MISSING || rainfall >= 0) {
          annualData[station][year].rainfallSum += rainfall;
          annualData[station][year].rainfallCount++;
        }

        if (tmax !== MISSING) {
          annualData[station][year].tmaxSum += tmax;
          annualData[station][year].tmaxCount++;
        }

        if (tmin !== MISSING) {
          annualData[station][year].tminSum += tmin;
          annualData[station][year].tminCount++;
        }

        // -------- Station-month --------
        if (!monthlyData[station]) monthlyData[station] = {};
        if (!monthlyData[station][month]) {
          monthlyData[station][month] = {
            tmaxSum: 0,
            tmaxCount: 0,
            tminSum: 0,
            tminCount: 0,
          };
        }

        if (tmax !== MISSING) {
          monthlyData[station][month].tmaxSum += tmax;
          monthlyData[station][month].tmaxCount++;
        }

        if (tmin !== MISSING) {
          monthlyData[station][month].tminSum += tmin;
          monthlyData[station][month].tminCount++;
        }
      })
      .on("end", resolve)
      .on("error", reject);
  });

  // ---------------- COMPUTE CLIMATE NORMALS PER STATION ----------------
  for (const station in annualData) {
    // Rainfall Normals
    let rainfallSum = 0;
    let rainfallCount = 0;
    // Tmax Normals
    let tmaxSum = 0;
    let tmaxCount = 0;
    // Tmin Normals
    let tminSum = 0;
    let tminCount = 0;

    for (const year in annualData[station]) {
      const a = annualData[station][year];

      if (a.rainfallSum !== MISSING) {
        rainfallSum += a.rainfallSum;
        rainfallCount++;
      }
      if (a.tmaxCount > 0 && a.tmaxSum !== MISSING) {
        tmaxSum += a.tmaxSum / a.tmaxCount;
        tmaxCount++;
      }
      if (a.tmaxCount > 0 && a.tminSum !== MISSING) {
        tminSum += a.tminSum / a.tminCount;
        tminCount++;
      }
    }

    for (const year in annualData[station]) {
      annualData[station][year].rainfallNormal = rainfallCount > 0 ? rainfallSum / rainfallCount : MISSING;
      annualData[station][year].tmaxNormal = tmaxCount > 0 ? tmaxSum / tmaxCount : MISSING;
      annualData[station][year].tminNormal = tminCount > 0 ? tminSum / tminCount : MISSING;
    }
  }

  // ---------------- BUILD ANNUAL NORMALS OUTPUT ----------------
  const annualRows = [];

  for (const station in annualData) {
    let rainfallSum = 0;
    let rainfallCount = 0;

    let tmaxSum = 0;
    let tmaxCount = 0;

    let tminSum = 0;
    let tminCount = 0;

    for (const year in annualData[station]) {
      const a = annualData[station][year];

      // Rainfall Normals
      if (a.rainfallSum !== MISSING) {
        rainfallSum += a.rainfallSum;
        rainfallCount++;
      }

      // Tmax Normals
      if (a.tmaxCount > 0 && a.tmaxSum !== MISSING) {
        tmaxSum += a.tmaxSum / a.tmaxCount;
        tmaxCount++;
      }
      // Tmin Normals
      if (a.tminCount > 0 && a.tminSum !== MISSING) {
        tminSum += a.tminSum / a.tminCount;
        tminCount++;
      }
    }

    for (const year in annualData[station]) {
      const a = annualData[station][year];

      annualData[station][year].rainfallNormal = rainfallCount > 0 ? rainfallSum / rainfallCount : MISSING;
      const rAnomaly = a.rainfallSum - a.rainfallNormal;
      annualData[station][year].rainfallAnomaly = rainfallCount > 0 ? rAnomaly : MISSING;
      annualData[station][year].rainfallPerAnomaly = rainfallCount > 0 ? (rAnomaly / a.rainfallNormal) * 100 : MISSING;

      annualData[station][year].tmaxNormal = tmaxCount > 0 ? tmaxSum / tmaxCount : MISSING;
      const tmaxAnomaly = (a.tmaxSum / a.tmaxCount) - a.tmaxNormal;
      annualData[station][year].tmaxAnomaly = tmaxCount > 0 ? tmaxAnomaly : MISSING;
      annualData[station][year].tmaxPerAnomaly = tmaxCount > 0 ? (tmaxAnomaly / a.tmaxNormal) * 100 : MISSING;

      annualData[station][year].tminNormal = tminCount > 0 ? tminSum / tminCount : MISSING;
      const tminAnomaly = (a.tminSum / a.tminCount) - a.tminNormal;
      annualData[station][year].tminAnomaly = tminCount > 0 ? tminAnomaly : MISSING;
      annualData[station][year].tminPerAnomaly = tminCount > 0 ? (tminAnomaly / a.tminNormal) * 100 : MISSING;

      annualRows.push({
        station_name: station,
        year: Number(year),
        total_rainfall: a.rainfallCount > 0 ? a.rainfallSum : MISSING,
        mean_rainfall:
          a.rainfallCount > 0 ? a.rainfallSum / a.rainfallCount : MISSING,
        normal_rainfall: a.rainfallNormal,
        anomaly_rainfall: a.rainfallCount > 0 ? a.rainfallAnomaly : MISSING,
        peranomaly_rainfall: a.rainfallCount > 0 ? a.rainfallPerAnomaly : MISSING,
        mean_tmax: a.tmaxCount > 0 ? a.tmaxSum / a.tmaxCount : MISSING,
        normal_tmax: a.tmaxNormal,
        anomaly_tmax: a.tmaxCount > 0 ? a.tmaxAnomaly : MISSING,
        peranomaly_tmax: a.tmaxCount > 0 ? a.tmaxPerAnomaly : MISSING,
        mean_tmin: a.tminCount > 0 ? a.tminSum / a.tminCount : MISSING,
        normal_tmin: a.tminNormal,
        anomaly_tmin: a.tminCount > 0 ? a.tminAnomaly : MISSING,
        peranomaly_tmin: a.tminCount > 0 ? a.tminPerAnomaly : MISSING,
      });
    }


  }

  annualRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.year - b.year
  );

  // ---------------- BUILD MONTHLY NORMALS OUTPUT ----------------
  const monthlyRows = [];

  for (const station in monthlyData) {
    for (const month in monthlyData[station]) {
      const t = monthlyData[station][month];

      monthlyRows.push({
        station_name: station,
        month: Number(month),
        mean_tmax: t.tmaxCount > 0 ? t.tmaxSum / t.tmaxCount : MISSING,
        mean_tmin: t.tminCount > 0 ? t.tminSum / t.tminCount : MISSING,
      });
    }
  }

  monthlyRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.month - b.month
  );

  // ---------------- WRITE FILES ----------------
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  await Promise.all([
    new Promise((resolve, reject) => {
      write(annualRows, { headers: true })
        .pipe(fs.createWriteStream(ANNUAL_OUT))
        .on("finish", resolve)
        .on("error", reject);
    }),
    new Promise((resolve, reject) => {
      write(monthlyRows, { headers: true })
        .pipe(fs.createWriteStream(MONTHLY_OUT))
        .on("finish", resolve)
        .on("error", reject);
    }),
  ]);

  console.log("Annual rainfall CSV created:", ANNUAL_OUT);
  console.log("Annual temperature CSV created:", MONTHLY_OUT);
}

async function computeSeasonal() {
  const MONTHLY_FILE = path.join(OUTPUT_DIR, "monthly.csv");
  const OUTPUT_FILE = path.join(OUTPUT_DIR, "seasonal_normals.csv");

  /**
   * data[station][season][seasonYear] = {
   *   rainfall: { sum, count },
   *   tmax: { sum, count },
   *   tmin: { sum, count }
   * }
   */
  const data = {};

  function getSeason(year, month) {
    if (month === 12) return { season: "DJF", seasonYear: year + 1 };
    if (month === 1 || month === 2) return { season: "DJF", seasonYear: year };
    if (month >= 3 && month <= 5) return { season: "MAM", seasonYear: year };
    if (month >= 6 && month <= 8) return { season: "JJA", seasonYear: year };
    return { season: "SON", seasonYear: year };
  }

  // ---------------- READ MONTHLY CSV ----------------
  await new Promise((resolve, reject) => {
    fs.createReadStream(MONTHLY_FILE)
      .pipe(csv())
      .on("data", (row) => {
        const station = row.station_name;
        const year = Number(row.year);
        const month = Number(row.month);

        if (Number.isNaN(year) || Number.isNaN(month)) return;

        const { season, seasonYear } = getSeason(year, month);

        // ---- PERIOD FILTER (SEASON-BASED) ----
        if (seasonYear < START_YEAR || seasonYear > END_YEAR) return;

        const rainfall = Number(row.rainfall);
        const tmax = Number(row.tmax);
        const tmin = Number(row.tmin);

        if (!data[station]) data[station] = {};
        if (!data[station][season]) data[station][season] = {};
        if (!data[station][season][seasonYear]) {
          data[station][season][seasonYear] = {
            rainfall: { sum: 0, count: 0 },
            tmax: { sum: 0, count: 0 },
            tmin: { sum: 0, count: 0 },
          };
        }

        const s = data[station][season][seasonYear];

        // -------- MONTHLY CONTRIBUTIONS --------
        if (rainfall !== MISSING && rainfall >= 0) {
          s.rainfall.sum += rainfall;
          s.rainfall.count++;
        }

        if (tmax !== MISSING) {
          s.tmax.sum += tmax;
          s.tmax.count++;
        }

        if (tmin !== MISSING) {
          s.tmin.sum += tmin;
          s.tmin.count++;
        }
      })
      .on("end", resolve)
      .on("error", reject);
  });

  // ---------------- BUILD SEASONAL NORMALS ----------------
  const rows = [];

  for (const station in data) {
    for (const season in data[station]) {
      let rainSum = 0, rainCount = 0;
      let tmaxSum = 0, tmaxCount = 0;
      let tminSum = 0, tminCount = 0;

      for (const year in data[station][season]) {
        const s = data[station][season][year];

        // Require complete season (3 months)
        if (s.rainfall.count === 3) {
          rainSum += s.rainfall.sum;
          rainCount++; // ✅ ONE per season-year
        }

        if (s.tmax.count === 3) {
          tmaxSum += s.tmax.sum / 3;
          tmaxCount++;
        }

        if (s.tmin.count === 3) {
          tminSum += s.tmin.sum / 3;
          tminCount++;
        }
      }

      rows.push({
        station_name: station,
        season,
        total_rainfall: rainCount > 0 ? rainSum : MISSING,
        mean_rainfall: rainCount > 0 ? rainSum / rainCount : MISSING,
        mean_tmax: tmaxCount > 0 ? tmaxSum / tmaxCount : MISSING,
        mean_tmin: tminCount > 0 ? tminSum / tminCount : MISSING,
      });
    }
  }

  // ---------------- SORT ----------------
  rows.sort(
    (a, b) =>
      a.station_name.localeCompare(b.station_name) ||
      a.season.localeCompare(b.season)
  );

  // ---------------- WRITE CSV ----------------
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  await new Promise((resolve, reject) => {
    write(rows, { headers: true })
      .pipe(fs.createWriteStream(OUTPUT_FILE))
      .on("finish", resolve)
      .on("error", reject);
  });

  console.log("Seasonal climatology CSV created:", OUTPUT_FILE);
}


// computeMonthly();
computeAnnual();
// computeSeasonal();
// computeStationStartYear();
