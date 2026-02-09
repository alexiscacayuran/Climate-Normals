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
const PERIOD = END_YEAR - START_YEAR + 1;

const MISSING = -999;
const MAX_MISSING_RATIO = 0.1;
// ---------------------------------------

// Leap year check
function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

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

  const RAINFALL_OUT = path.join(OUTPUT_DIR, "annual_rainfall.csv");
  const TEMP_OUT = path.join(OUTPUT_DIR, "annual_temperature.csv");

  // ---------------- CONTAINERS ----------------
  const rainfallData = {};
  const tempData = {};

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

        // -------- Rainfall (station-year) --------
        if (!rainfallData[station]) rainfallData[station] = {};
        if (!rainfallData[station][year]) {
          rainfallData[station][year] = {
            sum: 0,
            missingCount: 0,
          };
        }

        if (rainfall === MISSING) {
          rainfallData[station][year].missingCount++;
        } else {
          rainfallData[station][year].sum += rainfall;
        }

        // -------- Temperature (station-month) --------
        if (!tempData[station]) tempData[station] = {};
        if (!tempData[station][month]) {
          tempData[station][month] = {
            tmaxSum: 0,
            tminSum: 0,
            missingCount: 0,
          };
        }

        if (tmax === MISSING || tmin === MISSING) {
          tempData[station][month].missingCount++;
        } else {
          tempData[station][month].tmaxSum += tmax;
          tempData[station][month].tminSum += tmin;
        }
      })
      .on("end", resolve)
      .on("error", reject);
  });

  // ---------------- BUILD RAINFALL OUTPUT ----------------
  const rainfallRows = [];

  for (const station in rainfallData) {
    for (const year in rainfallData[station]) {
      const r = rainfallData[station][year];

      rainfallRows.push({
        station_name: station,
        year: Number(year),
        total_rainfall:
          r.missingCount > PERIOD * MAX_MISSING_RATIO ? MISSING : r.sum,
        mean_rainfall:
          r.missingCount > PERIOD * MAX_MISSING_RATIO
            ? MISSING
            : r.sum / PERIOD,
      });
    }
  }

  rainfallRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.year - b.year
  );

  // ---------------- BUILD TEMPERATURE OUTPUT ----------------
  const tempRows = [];

  for (const station in tempData) {
    for (const month in tempData[station]) {
      const t = tempData[station][month];

      tempRows.push({
        station_name: station,
        month: Number(month),
        mean_tmax:
          t.missingCount > PERIOD * MAX_MISSING_RATIO
            ? MISSING
            : t.tmaxSum / PERIOD,
        mean_tmin:
          t.missingCount > PERIOD * MAX_MISSING_RATIO
            ? MISSING
            : t.tminSum / PERIOD,
      });
    }
  }

  tempRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.month - b.month
  );

  // ---------------- WRITE FILES ----------------
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  await Promise.all([
    new Promise((resolve, reject) => {
      write(rainfallRows, { headers: true })
        .pipe(fs.createWriteStream(RAINFALL_OUT))
        .on("finish", resolve)
        .on("error", reject);
    }),
    new Promise((resolve, reject) => {
      write(tempRows, { headers: true })
        .pipe(fs.createWriteStream(TEMP_OUT))
        .on("finish", resolve)
        .on("error", reject);
    }),
  ]);

  console.log("Annual rainfall CSV created:", RAINFALL_OUT);
  console.log("Annual temperature CSV created:", TEMP_OUT);
}

async function computeSeasonal() {
  const OUTPUT_FILE = path.join(__dirname, "output", "seasonal.csv");

  /**
   * data[station][year][season] = {
   *   totalDays,
   *   rainfall: { sum, missingCount },
   *   tmax: { max, missingCount },
   *   tmin: { min, missingCount }
   * }
   */
  const data = {};

  const files = await glob(`${INPUT_DIR}/*.csv`);

  // Helper: determine season and season-year
  function getSeason(year, month) {
    if (month === 12) return { season: "DJF", seasonYear: year + 1 };
    if (month === 1 || month === 2) return { season: "DJF", seasonYear: year };
    if (month >= 3 && month <= 5) return { season: "MAM", seasonYear: year };
    if (month >= 6 && month <= 8) return { season: "JJA", seasonYear: year };
    return { season: "SON", seasonYear: year };
  }

  for (const filePath of files) {
    const station = path.basename(filePath, ".csv");

    await new Promise((resolve, reject) => {
      fs.createReadStream(filePath)
        .pipe(csv())
        .on("data", (row) => {
          const year = Number(row.YEAR);
          const month = Number(row.MONTH);

          if (Number.isNaN(year) || Number.isNaN(month)) return;

          const { season, seasonYear } = getSeason(year, month);

          // ---- Period filter ----
          if (seasonYear < START_YEAR || seasonYear > END_YEAR) return;

          const rainfall = Number(row.RAINFALL);
          const tmax = Number(row.TMAX);
          const tmin = Number(row.TMIN);

          if (!data[station]) data[station] = {};
          if (!data[station][seasonYear]) data[station][seasonYear] = {};
          if (!data[station][seasonYear][season]) {
            // Seasonal day counts
            const febDays =
              season === "DJF" && isLeapYear(seasonYear) ? 29 : 28;
            const totalDays = season === "DJF" ? 31 + 31 + febDays : 92;

            data[station][seasonYear][season] = {
              totalDays,
              rainfall: { sum: 0, missingCount: 0 },
              tmax: { max: -Infinity, missingCount: 0 },
              tmin: { min: Infinity, missingCount: 0 },
            };
          }

          const record = data[station][seasonYear][season];

          // ---- Rainfall ----
          if (rainfall === MISSING) {
            record.rainfall.missingCount++;
          } else {
            record.rainfall.sum += rainfall;
          }

          // ---- Tmax ----
          if (tmax === MISSING) {
            record.tmax.missingCount++;
          } else {
            record.tmax.max = Math.max(record.tmax.max, tmax);
          }

          // ---- Tmin ----
          if (tmin === MISSING) {
            record.tmin.missingCount++;
          } else {
            record.tmin.min = Math.min(record.tmin.min, tmin);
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
      for (const season in data[station][year]) {
        const r = data[station][year][season];
        const maxMissingDays = r.totalDays * MAX_MISSING_RATIO;

        rows.push({
          station_name: station,
          year: Number(year),
          season,
          seasonal_rainfall:
            r.rainfall.missingCount >= maxMissingDays
              ? MISSING
              : r.rainfall.sum / r.totalDays,
          seasonal_tmax:
            r.tmax.missingCount >= maxMissingDays || r.tmax.max === -Infinity
              ? MISSING
              : r.tmax.max,
          seasonal_tmin:
            r.tmin.missingCount >= maxMissingDays || r.tmin.min === Infinity
              ? MISSING
              : r.tmin.min,
        });
      }
    }
  }

  // ---------------- SORT OUTPUT ----------------
  rows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.year - b.year
  );

  // ---------------- WRITE CSV ----------------
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });

  await new Promise((resolve, reject) => {
    write(rows, { headers: true })
      .pipe(fs.createWriteStream(OUTPUT_FILE))
      .on("finish", resolve)
      .on("error", reject);
  });

  console.log("Seasonal climatology CSV created:", OUTPUT_FILE);
  return;
}

// computeMonthly();
computeAnnual();
// computeSeasonal();
// computeStationStartYear();
