-- CreateTable
CREATE TABLE "_sql_migrations" (
    "id" UUID NOT NULL,
    "name" VARCHAR(511) NOT NULL,
    "checksum" VARCHAR(64) NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL,
    "duration" INTEGER NOT NULL,

    CONSTRAINT "_sql_migrations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "_sql_migrations_name_key" ON "_sql_migrations"("name");
