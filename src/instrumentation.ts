export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureDbInitialized } = await import('@/lib/db');
    await ensureDbInitialized();

    if (
      process.env.NEXT_PHASE !== 'phase-production-build' &&
      !process.env.VITEST
    ) {
      const { startScheduler } = await import('@/lib/scheduler');
      startScheduler();
    }
  }
}
