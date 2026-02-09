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

const START_YEAR = 1991;
const END_YEAR = 2020;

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

async function computeAnnual() {
  const OUTPUT_FILE = path.join(__dirname, "output", "annual.csv");

  /**
   * data[station][year] = {
   *   totalDays,
   *   rainfall: { sum, missingCount },
   *   tmax: { max, missingCount },
   *   tmin: { min, missingCount }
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

          // ---- Period filter ----
          if (year < START_YEAR || year > END_YEAR) return;

          const rainfall = Number(row.RAINFALL);
          const tmax = Number(row.TMAX);
          const tmin = Number(row.TMIN);

          if (!data[station]) data[station] = {};
          if (!data[station][year]) {
            data[station][year] = {
              totalDays: isLeapYear(year) ? 366 : 365,
              rainfall: { sum: 0, missingCount: 0 },
              tmax: { max: -Infinity, missingCount: 0 },
              tmin: { min: Infinity, missingCount: 0 },
            };
          }

          const record = data[station][year];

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
      const r = data[station][year];
      const maxMissingDays = r.totalDays * MAX_MISSING_RATIO;

      // ---- Rainfall ----
      const annualRainfall =
        r.rainfall.missingCount >= maxMissingDays ? MISSING : r.rainfall.sum; //r.rainfall.sum / r.totalDays;

      // ---- Tmax ----
      const annualTmax =
        r.tmax.missingCount >= maxMissingDays || r.tmax.max === -Infinity
          ? MISSING
          : r.tmax.max;

      // ---- Tmin ----
      const annualTmin =
        r.tmin.missingCount >= maxMissingDays || r.tmin.min === Infinity
          ? MISSING
          : r.tmin.min;

      rows.push({
        station_name: station,
        year: Number(year),
        annual_rainfall: annualRainfall,
        annual_tmax: annualTmax,
        annual_tmin: annualTmin,
      });
    }
  }

  // ---------------- SORT OUTPUT ----------------
  rows.sort((a, b) => {
    const stationCompare = a.station_name.localeCompare(b.station_name);
    if (stationCompare !== 0) return stationCompare;
    return a.year - b.year;
  });

  // ---------------- WRITE CSV ----------------
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });

  await new Promise((resolve, reject) => {
    write(rows, { headers: true })
      .pipe(fs.createWriteStream(OUTPUT_FILE))
      .on("finish", resolve)
      .on("error", reject);
  });

  console.log(
    `Annual climatology (${START_YEAR}-${END_YEAR}) with missing-data threshold created:`,
    OUTPUT_FILE
  );

  return;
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

computeAnnual();
computeSeasonal();
computeStationStartYear();
