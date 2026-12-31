async function main() {
  const { runMigrations } = await import('../db/client.ts')
  runMigrations()
  const { fetchRosterSlice, saveRosterRows, rosterCount } =
    await import('../services/rosterImport.ts')
  const arg = process.env.ROSTER_SLICES
  const slices: (number | null)[] = arg
    ? arg.split(',').map((s) => (s === 'no-dob' ? null : Number(s)))
    : (await import('../services/rosterImport.ts')).rosterSlices()
  let failed = 0
  for (const year of slices) {
    try {
      const rows = await fetchRosterSlice(year)
      const { written, skipped } = saveRosterRows(rows)
      console.log(`${year ?? 'no-dob'}: ${rows.length} rows, ${written} written, ${skipped} skipped`)
    } catch (e) {
      failed++
      console.log(`${year ?? 'no-dob'}: FAILED ${(e as Error).message}`)
    }
    await new Promise((r) => setTimeout(r, 1200))
  }
  console.log(`ROSTER TOTAL ${rosterCount()} (${failed} slices failed)`)
}
main()
