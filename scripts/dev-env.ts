// With --watch-path on macOS, --env-file makes Node watch its entire parent
// directory, including Electron's frequently written .client-data directory.
process.loadEnvFile(new URL('../.env', import.meta.url));
