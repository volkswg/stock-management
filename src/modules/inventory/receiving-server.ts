import 'server-only';
import { receiving } from './application/receiving';
import { PostgresReceiving } from './infrastructure/postgres/receiving';
export { ReceivingError } from './domain/receiving';
export function createReceiving() { return receiving(new PostgresReceiving()); }
