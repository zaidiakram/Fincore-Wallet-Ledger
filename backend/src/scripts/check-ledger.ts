import { pool } from '../db';
import { checkLedger } from '../ledger-check';

// npm run ledger:check -w backend   (exit code 1 if the ledger is not balanced)
async function main() {
  const result = await checkLedger(pool);
  console.table(result.totalsByCurrency);
  if (result.balanced) {
    console.log('Ledger is balanced: debits equal credits in every currency and every transaction.');
  } else {
    console.error('LEDGER NOT BALANCED');
    console.table(result.unbalancedTransactions);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());