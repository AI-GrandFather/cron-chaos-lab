# Contributing to cron-chaos-lab

Contributions are welcome. Keep the project aligned with its core constraints:

1. **Zero external dependencies**: Everything runs on built-in Node.js 20+ ESM modules and `Intl.DateTimeFormat`.
2. **Exact timezone math**: Never approximate DST with fixed offsets or 86,400-second day additions.
3. **Verifiable tests**: Add regression tests in `test/run.mjs` for every bug fix or new scanner/auditor capability, and make sure `npm test` passes 100%.

## Local Development

```bash
git clone https://github.com/AI-GrandFather/cron-chaos-lab.git
cd cron-chaos-lab
npm test
```
