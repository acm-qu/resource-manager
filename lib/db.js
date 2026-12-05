import pg from 'pg';

// Small pool: the governor and the website each hold at most 3 connections.
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
export const q = (text, params) => pool.query(text, params).then((r) => r.rows);
