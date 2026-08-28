/**
 * builder/defTable/index.js — Multi-DB Provisioner Factory
 * ===========================================================
 * Entry point for application creation. Routes to the correct
 * DB-specific provisioner based on dbUser.dbtype.
 *
 * All provisioners expose the same interface:
 *   async createDBDefTable(dbUser) → 'Create Db' | errorMessage
 *
 * dbUser shape:
 *   { lable, server, port, service, user, password,
 *     newUser, NewPassword, dbtype, sql? }
 */

'use strict';

async function createDBDefTable(dbUser) {
  const dbtype = (dbUser.dbtype || 'postgres').toLowerCase();

  switch (dbtype) {
    case 'postgres':
    case 'pg':
      return require('./createDB_postgres').createDBDefTable(dbUser);

    case 'oracle':
      return require('./createDB_oracle').createDBDefTable(dbUser);

    case 'mssql':
    case 'sqlserver':
      return require('./createDB_mssql').createDBDefTable(dbUser);

    case 'mysql':
    case 'mariadb':
      return require('./createDB_mysql').createDBDefTable(dbUser);

    default:
      throw new Error(
        `Unsupported dbtype "${dbtype}". Supported: postgres, oracle, mssql, mysql`
      );
  }
}

module.exports = { createDBDefTable };