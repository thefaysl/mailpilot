import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { hasFts5, migrate, MIGRATIONS, schemaVersion } from '../../src/main/storage/db'

const mem = () => new Database(':memory:')

describe('migrate', () => {
  it('applies all migrations to a fresh database', () => {
    const db = mem()
    expect(migrate(db)).toBe(MIGRATIONS.length)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'local_preferences'").get()).toBeTruthy()
  })

  it('is idempotent on re-run and keeps data', () => {
    const db = mem()
    migrate(db)
    db.prepare("INSERT INTO local_preferences VALUES ('theme', '\"dark\"', '2026-01-01T00:00:00Z')").run()
    migrate(db)
    expect(db.prepare('SELECT count(*) AS n FROM local_preferences').get()).toEqual({ n: 1 })
  })

  it('rolls back a failing migration and leaves the version unchanged', () => {
    const db = mem()
    const broken = [...MIGRATIONS, { version: MIGRATIONS.length + 1, sql: 'CREATE TABLE half_done (x); SELECT * FROM nope;' }]
    expect(() => migrate(db, broken)).toThrow()
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half_done'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version instead of resetting it', () => {
    const db = mem()
    db.pragma(`user_version = ${MIGRATIONS.length + 5}`)
    expect(() => migrate(db)).toThrow(/newer than this app/)
  })

  it('rejects out-of-order migration lists', () => {
    expect(() => migrate(mem(), [{ version: 2, sql: '' }])).toThrow(/numbered 1..n/)
  })
})

describe('hasFts5', () => {
  it('reports FTS5 available and leaves no probe table behind', () => {
    const db = mem()
    expect(hasFts5(db)).toBe(true)
    expect(db.prepare("SELECT name FROM temp.sqlite_master WHERE name = 'fts5_probe'").get()).toBeUndefined()
  })
})
