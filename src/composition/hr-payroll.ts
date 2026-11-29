import "server-only";
import type { BusinessDatabase as Storage } from "@/composition/postgres/service";
import type { PayrollReaders } from "@/modules/hr/application/ports/payroll";
import { createHRPayrollReaders } from "@/modules/hr/server";
import { createSalesDashboardReader } from "@/modules/sales/server";

// Only Sales transport composition remains outside HR; HR owns its workforce readers.
export function createPayrollReaders(service: Storage): PayrollReaders {
  return createHRPayrollReaders(service, createSalesDashboardReader(service));
}
