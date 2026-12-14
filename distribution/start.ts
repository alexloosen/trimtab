import { launch } from './launcher.ts';

try {
  await launch(process.argv.slice(2));
} catch (error) {
  console.error('Trimtab could not start.');
  console.error(error instanceof Error ? error.message : 'Check the setup guide and try again.');
  process.exitCode = 1;
}
