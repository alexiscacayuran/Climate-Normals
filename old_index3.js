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
  const RAINFALL_OUT = path.join(OUTPUT_DIR, "annual_rainfall.csv");
  const TEMP_OUT = path.join(OUTPUT_DIR, "annual_temperature.csv");

  const rainfallData = {};
  const tempMonthly = {};

  const files = await glob(`${INPUT_DIR}/*.csv`);

  for (const filePath of files) {
    const station = path.basename(filePath, ".csv");

    await new Promise((resolve, reject) => {
      fs.createReadStream(filePath)
        .pipe(csv())
        .on("data", (row) => {
          const year = Number(row.YEAR);
          const month = Number(row.MONTH);

          if (year < START_YEAR || year > END_YEAR) return;
          if (month < 1 || month > 12) return;

          const rainfall = Number(row.RAINFALL);
          const tmax = Number(row.TMAX);
          const tmin = Number(row.TMIN);

          // ---------- RAINFALL ----------
          if (!rainfallData[station]) rainfallData[station] = {};
          if (!rainfallData[station][year]) {
            rainfallData[station][year] = {
              sum: 0,
              missingDays: 0,
              totalDays: 0,
            };
          }

          const r = rainfallData[station][year];
          r.totalDays++;

          if (rainfall === MISSING || rainfall < 0) {
            r.missingDays++;
          } else {
            r.sum += rainfall;
          }

          // ---------- TEMPERATURE (DIRECT MONTHLY CLIMATOLOGY) ----------
          if (!tempMonthly[station]) tempMonthly[station] = {};
          if (!tempMonthly[station][month]) {
            tempMonthly[station][month] = {
              tmaxSum: 0,
              tminSum: 0,
              validDays: 0,
              missingDays: 0,
            };
          }

          const t = tempMonthly[station][month];

          if (tmax === MISSING || tmin === MISSING) {
            t.missingDays++;
          } else {
            t.tmaxSum += tmax;
            t.tminSum += tmin;
            t.validDays++;
          }
        })
        .on("end", resolve)
        .on("error", reject);
    });
  }

  // ================= ANNUAL RAINFALL =================
  const rainfallRows = [];

  for (const station in rainfallData) {
    for (const year in rainfallData[station]) {
      const r = rainfallData[station][year];
      const maxMissing = r.totalDays * MAX_MISSING_RATIO;

      rainfallRows.push({
        station_name: station,
        year: Number(year),
        total_rainfall: r.missingDays > maxMissing ? MISSING : r.sum,
        mean_rainfall: r.missingDays > maxMissing ? MISSING : r.sum / PERIOD,
      });
    }
  }

  rainfallRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.year - b.year
  );

  // ================= CLIMATOLOGICAL MONTHLY TEMPERATURE =================
  const tempRows = [];

  for (const station in tempMonthly) {
    for (const month in tempMonthly[station]) {
      const t = tempMonthly[station][month];

      const expectedDays = getDaysInMonth(Number(month), START_YEAR, END_YEAR);
      const maxMissing = expectedDays * MAX_MISSING_RATIO;

      tempRows.push({
        station_name: station,
        month: Number(month),
        mean_tmax:
          t.missingDays > maxMissing || t.validDays === 0
            ? MISSING
            : t.tmaxSum / t.validDays,
        mean_tmin:
          t.missingDays > maxMissing || t.validDays === 0
            ? MISSING
            : t.tminSum / t.validDays,
      });
    }
  }

  tempRows.sort(
    (a, b) => a.station_name.localeCompare(b.station_name) || a.month - b.month
  );

  // ================= WRITE FILES =================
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
  console.log("Climatological monthly temperature CSV created:", TEMP_OUT);
}

async function computeSeasonal() {
  const OUTPUT_FILE = path.join(OUTPUT_DIR, "seasonal.csv");

  /**
   * data[station][season] = {
   *   rainfall: { sum, missingDays, totalDays },
   *   tmax: { sum, count, missingDays },
   *   tmin: { sum, count, missingDays }
   * }
   */
  const data = {};

  const files = await glob(`${INPUT_DIR}/*.csv`);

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

          // ---- PERIOD FILTER (SEASON-BASED) ----
          if (seasonYear < START_YEAR || seasonYear > END_YEAR) return;

          const rainfall = Number(row.RAINFALL);
          const tmax = Number(row.TMAX);
          const tmin = Number(row.TMIN);

          if (!data[station]) data[station] = {};
          if (!data[station][season]) {
            data[station][season] = {
              rainfall: { sum: 0, missingDays: 0, totalDays: 0 },
              tmax: { sum: 0, count: 0, missingDays: 0 },
              tmin: { sum: 0, count: 0, missingDays: 0 },
            };
          }

          const s = data[station][season];

          // -------- RAINFALL --------
          s.rainfall.totalDays++;

          if (rainfall === MISSING || rainfall < 0) {
            s.rainfall.missingDays++;
          } else {
            s.rainfall.sum += rainfall;
          }

          // -------- TMAX --------
          if (tmax === MISSING) {
            s.tmax.missingDays++;
          } else {
            s.tmax.sum += tmax;
            s.tmax.count++;
          }

          // -------- TMIN --------
          if (tmin === MISSING) {
            s.tmin.missingDays++;
          } else {
            s.tmin.sum += tmin;
            s.tmin.count++;
          }
        })
        .on("end", resolve)
        .on("error", reject);
    });
  }

  // ---------------- BUILD OUTPUT ----------------
  const rows = [];

  for (const station in data) {
    for (const season in data[station]) {
      const s = data[station][season];
      const maxMissing = s.rainfall.totalDays * MAX_MISSING_RATIO;

      const rainfallMissing = s.rainfall.missingDays > maxMissing;
      const tmaxMissing = s.tmax.missingDays > maxMissing || s.tmax.count === 0;
      const tminMissing = s.tmin.missingDays > maxMissing || s.tmin.count === 0;

      rows.push({
        station_name: station,
        season,
        total_rainfall: rainfallMissing ? MISSING : s.rainfall.sum,
        mean_rainfall: rainfallMissing
          ? MISSING
          : s.rainfall.sum / s.rainfall.totalDays,
        mean_tmax: tmaxMissing ? MISSING : s.tmax.sum / s.tmax.count,
        mean_tmin: tminMissing ? MISSING : s.tmin.sum / s.tmin.count,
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
// computeAnnual();
computeSeasonal();
// computeStationStartYear();
