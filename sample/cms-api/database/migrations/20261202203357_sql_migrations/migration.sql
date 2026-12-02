-- CreateTable
CREATE TABLE "_sql_migrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "appliedAt" DATETIME NOT NULL,
    "duration" INTEGER NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "_sql_migrations_name_key" ON "_sql_migrations"("name");
