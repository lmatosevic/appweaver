-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_DailyReport" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "date" TEXT NOT NULL,
    "transactions" INTEGER NOT NULL,
    "income" INTEGER NOT NULL,
    "expenses" INTEGER NOT NULL,
    "net" INTEGER NOT NULL,
    "categories" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_DailyReport" ("categories", "createdAt", "date", "expenses", "id", "income", "net", "transactions", "updatedAt") SELECT "categories", "createdAt", "date", "expenses", "id", "income", "net", "transactions", "updatedAt" FROM "DailyReport";
DROP TABLE "DailyReport";
ALTER TABLE "new_DailyReport" RENAME TO "DailyReport";
CREATE UNIQUE INDEX "DailyReport_date_key" ON "DailyReport"("date");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
