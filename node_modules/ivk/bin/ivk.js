#!/usr/bin/env node
let cli;
try {
  cli = await import('../dist/cli.js');
} catch (error) {
  // A tool-call hook that cannot run refuses the call: harnesses read exit 2 as a refusal.
  if (process.argv[2] === 'hook') {
    process.stderr.write(
      `Refused: Intent Verification Kit's hook failed while checking this call (${error instanceof Error ? error.message : String(error)}). ` +
        'This is the hook failing, not a rule being broken. Check the hook ("npm run build", "ivk hooks status") and say so.\n',
    );
    process.exit(2);
  }
  throw error;
}

await cli.buildProgram().parseAsync();
