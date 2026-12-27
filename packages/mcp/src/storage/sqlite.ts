import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuthStore, AuthorizationCodeRecord, OidcStateRecord, RefreshTokenRecord, McpUser, UserStore } from './interface.js';

export class SqliteAuthStore implements AuthStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, password_hash TEXT, created_at INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS authorization_codes (code TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, subject TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS refresh_tokens (token TEXT PRIMARY KEY, client_id TEXT NOT NULL, subject TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS oidc_states (state_hash TEXT PRIMARY KEY, code_verifier TEXT NOT NULL, nonce TEXT NOT NULL, purpose TEXT NOT NULL, oauth TEXT NOT NULL, expires INTEGER NOT NULL);'
    );
    try { this.db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT'); } catch { /* already exists */ }
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  saveAuthorizationCode(record: AuthorizationCodeRecord): void {
    this.db.prepare('INSERT INTO authorization_codes (code, client_id, redirect_uri, challenge, subject, scope, expires) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(record.code, record.clientId, record.redirectUri, record.challenge, record.subject, record.scope, record.expires);
  }

  consumeAuthorizationCode(code: string): AuthorizationCodeRecord | undefined {
    const row = this.db.prepare('SELECT code, client_id, redirect_uri, challenge, subject, scope, expires FROM authorization_codes WHERE code = ? AND expires >= ?')
      .get(code, Date.now()) as {code:string;client_id:string;redirect_uri:string;challenge:string;subject:string;scope:string;expires:number}|undefined;
    if (!row) {
      this.db.prepare('DELETE FROM authorization_codes WHERE code = ?').run(code);
      return undefined;
    }
    this.db.prepare('DELETE FROM authorization_codes WHERE code = ?').run(code);
    return { code: row.code, clientId: row.client_id, redirectUri: row.redirect_uri, challenge: row.challenge, subject: row.subject, scope: row.scope, expires: row.expires };
  }

  saveRefreshToken(record: RefreshTokenRecord): void {
    this.db.prepare('INSERT INTO refresh_tokens (token, client_id, subject, scope, expires) VALUES (?, ?, ?, ?, ?)')
      .run(record.token, record.clientId, record.subject, record.scope, record.expires);
  }

  getRefreshToken(token: string): RefreshTokenRecord | undefined {
    const row = this.db.prepare('SELECT token, client_id, subject, scope, expires FROM refresh_tokens WHERE token = ?')
      .get(token) as {token:string;client_id:string;subject:string;scope:string;expires:number}|undefined;
    if (!row || row.expires < Date.now()) {
      if (row) this.db.prepare('DELETE FROM refresh_tokens WHERE token = ?').run(token);
      return undefined;
    }
    return { token: row.token, clientId: row.client_id, subject: row.subject, scope: row.scope, expires: row.expires };
  }

  saveOidcState(record: OidcStateRecord): void {
    this.db.prepare('DELETE FROM oidc_states WHERE expires < ?').run(Date.now());
    this.db.prepare('INSERT INTO oidc_states (state_hash, code_verifier, nonce, purpose, oauth, expires) VALUES (?, ?, ?, ?, ?, ?)')
      .run(record.stateHash, record.codeVerifier, record.nonce, record.purpose, record.oauth, record.expires);
  }

  consumeOidcState(stateHash: string): OidcStateRecord | undefined {
    const row = this.db.prepare('DELETE FROM oidc_states WHERE state_hash = ? RETURNING state_hash, code_verifier, nonce, purpose, oauth, expires')
      .get(stateHash) as {state_hash:string;code_verifier:string;nonce:string;purpose:string;oauth:string;expires:number}|undefined;
    if (!row || row.expires < Date.now() || row.purpose !== 'oauth') return undefined;
    return { stateHash: row.state_hash, codeVerifier: row.code_verifier, nonce: row.nonce, purpose: 'oauth', oauth: row.oauth, expires: row.expires };
  }
}

export class SqliteUserStore implements UserStore {
  constructor(private readonly db: DatabaseSync) {
    // Links from an OIDC identity (issuer + subject) to a local user
    this.db.exec('CREATE TABLE IF NOT EXISTS oidc_identities (issuer TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_login_at INTEGER, PRIMARY KEY (issuer, subject));');
  }

  createUser(user: McpUser): void {
    this.db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, user.name, user.email ?? null, user.passwordHash ?? null, user.createdAt);
  }

  listUsers(): McpUser[] {
    const rows = this.db.prepare('SELECT id, name, email, password_hash, created_at FROM users ORDER BY name, id').all() as Array<{id:string;name:string;email:string|null;password_hash:string|null;created_at:number}>;
    return rows.map(row => ({ id: row.id, name: row.name, ...(row.email ? {email:row.email} : {}), ...(row.password_hash ? {passwordHash:row.password_hash} : {}), createdAt: row.created_at }));
  }

  getUser(id: string): McpUser | undefined {
    return this.map(this.db.prepare('SELECT id, name, email, password_hash, created_at FROM users WHERE id = ?').get(id) as {id:string;name:string;email:string|null;password_hash:string|null;created_at:number}|undefined);
  }

  getUserByEmail(email: string): McpUser | undefined {
    return this.map(this.db.prepare('SELECT id, name, email, password_hash, created_at FROM users WHERE lower(email) = lower(?)').get(email) as {id:string;name:string;email:string|null;password_hash:string|null;created_at:number}|undefined);
  }

  updateUser(id: string, patch: {name?:string;email?:string;passwordHash?:string}): McpUser | undefined {
    const current = this.getUser(id);
    if (!current) return undefined;
    this.db.prepare('UPDATE users SET name = ?, email = ?, password_hash = ? WHERE id = ?')
      .run(patch.name ?? current.name, patch.email ?? current.email ?? null, patch.passwordHash ?? current.passwordHash ?? null, id);
    return this.getUser(id);
  }

  deleteUser(id: string): boolean {
    this.db.prepare('DELETE FROM oidc_identities WHERE user_id = ?').run(id);
    return this.db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0;
  }

  getUserIdByOidcIdentity(issuer: string, subject: string): string | undefined {
    const row = this.db.prepare('SELECT user_id FROM oidc_identities WHERE issuer = ? AND subject = ?').get(issuer, subject) as {user_id:string}|undefined;
    return row?.user_id;
  }

  hasOidcIdentity(issuer: string, userId: string): boolean {
    return this.db.prepare('SELECT 1 FROM oidc_identities WHERE issuer = ? AND user_id = ?').get(issuer, userId) !== undefined;
  }

  linkOidcIdentity(issuer: string, subject: string, userId: string): void {
    const now = Date.now();
    this.db.prepare('INSERT INTO oidc_identities (issuer, subject, user_id, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)')
      .run(issuer, subject, userId, now, now);
  }

  unlinkOidcIdentity(issuer: string, subject: string): void {
    this.db.prepare('DELETE FROM oidc_identities WHERE issuer = ? AND subject = ?').run(issuer, subject);
  }

  touchOidcIdentity(issuer: string, subject: string): void {
    this.db.prepare('UPDATE oidc_identities SET last_login_at = ? WHERE issuer = ? AND subject = ?').run(Date.now(), issuer, subject);
  }

  private map(row: {id:string;name:string;email:string|null;password_hash:string|null;created_at:number}|undefined): McpUser|undefined {
    return row ? {id:row.id,name:row.name,...(row.email ? {email:row.email}:{}),...(row.password_hash ? {passwordHash:row.password_hash}:{}),createdAt:row.created_at} : undefined;
  }
}
