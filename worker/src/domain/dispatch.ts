import {
  createLocation,
  createLog,
  createVendor,
  deleteVendor,
  listLocations,
  listLogs,
  listUsers,
  listVendors,
  updateLocation,
  updateVendor,
} from "./admin";
import { generateBarcode, getBarcode } from "./barcode";
import { batchDetail, createBatch, listBatches, previewBatchNumber } from "./batches";
import { createBill, deleteBill, returnBill } from "./billing";
import { dashboard } from "./stats";
import { adjustStock, getLowStock, stockMovements, updateThreshold } from "./stock";
import {
  cancelTransfer,
  completeTransfer,
  createTransfer,
  deleteTransfer,
  getTransfer,
  listTransfers,
} from "./transfers";
import { fail, text, type CurrentUser } from "./util";

export const TRANSACTIONAL_OPERATIONS: Record<string, true> = {
  "stock.adjust": true,
  "batches.create": true,
  "bills.create": true,
  "bills.delete": true,
  "bills.return": true,
  "transfers.create": true,
  "transfers.complete": true,
  "transfers.cancel": true,
  "transfers.delete": true,
};

export type CustomOperation =
  | "stock.adjust"
  | "stock.threshold"
  | "stock.alerts"
  | "stock.movements"
  | "batches.create"
  | "batches.list"
  | "batches.next"
  | "batches.detail"
  | "vendors.list"
  | "vendors.create"
  | "vendors.update"
  | "vendors.delete"
  | "transfers.list"
  | "transfers.get"
  | "transfers.create"
  | "transfers.complete"
  | "transfers.cancel"
  | "transfers.delete"
  | "bills.create"
  | "bills.return"
  | "bills.delete"
  | "stats.dashboard"
  | "users.list"
  | "logs.create"
  | "logs.list"
  | "locations.list"
  | "locations.create"
  | "locations.update"
  | "barcode.get"
  | "barcode.generate";

export function runOperation(
  sql: SqlStorage,
  operation: string,
  payload: Record<string, unknown>,
  user: CurrentUser,
): unknown {
  switch (operation as CustomOperation) {
    case "stock.adjust":
      return adjustStock(sql, payload, user);
    case "stock.threshold":
      return updateThreshold(sql, payload);
    case "stock.alerts":
      return getLowStock(sql, text(payload.location_id));
    case "stock.movements":
      return stockMovements(sql, text(payload.product_id));
    case "batches.create":
      return createBatch(sql, payload, user);
    case "batches.list":
      return listBatches(sql, {
        vendor_id: text(payload.vendor_id),
        location_id: text(payload.location_id),
      });
    case "batches.next":
      return previewBatchNumber(sql);
    case "batches.detail":
      return batchDetail(sql, text(payload.id));
    case "vendors.list":
      return listVendors(sql);
    case "vendors.create":
      return createVendor(sql, payload);
    case "vendors.update":
      return updateVendor(sql, payload);
    case "vendors.delete":
      return deleteVendor(sql, text(payload.id));
    case "transfers.list":
      return listTransfers(sql, {
        status: text(payload.status),
        from_location: text(payload.from_location),
        to_location: text(payload.to_location),
      });
    case "transfers.get":
      return getTransfer(sql, text(payload.id));
    case "transfers.create":
      return createTransfer(sql, payload, user);
    case "transfers.complete":
      return completeTransfer(sql, text(payload.id), user);
    case "transfers.cancel":
      return cancelTransfer(sql, text(payload.id), user);
    case "transfers.delete":
      return deleteTransfer(sql, text(payload.id), user);
    case "bills.create":
      return createBill(sql, payload, user);
    case "bills.return":
      return returnBill(sql, payload, user);
    case "bills.delete":
      return deleteBill(sql, text(payload.id), user);
    case "stats.dashboard":
      return dashboard(sql, text(payload.shop_id));
    case "users.list":
      return listUsers(sql);
    case "logs.create":
      return createLog(sql, payload, user);
    case "logs.list":
      return listLogs(sql);
    case "locations.list":
      return listLocations(sql, text(payload.type));
    case "locations.create":
      return createLocation(sql, payload);
    case "locations.update":
      return updateLocation(sql, payload);
    case "barcode.get": {
      const { png } = getBarcode(sql, text(payload.id));
      return { png };
    }
    case "barcode.generate":
      return generateBarcode(sql, payload);
    default:
      fail(404, "not found");
  }
}
