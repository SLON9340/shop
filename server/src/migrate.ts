import { loadConfig } from './config.js';
import { migrate, openDatabase } from './db.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);
const applied = migrate(db);
console.log(applied.length ? `Применены миграции: ${applied.join(', ')}` : 'Новых миграций нет');
db.close();
