/*
  Warnings:

  - A unique constraint covering the columns `[usdcTransfer]` on the table `Order` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "BlockchainEventStatus" AS ENUM ('received', 'processed', 'failed');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "usdcAmount" VARCHAR(40),
ADD COLUMN     "usdcTransfer" VARCHAR(100);

-- CreateTable
CREATE TABLE "BlockchainEvent" (
    "id" UUID NOT NULL,
    "network" VARCHAR(64) NOT NULL,
    "listener" VARCHAR(255) NOT NULL,
    "address" VARCHAR(128) NOT NULL,
    "event" VARCHAR(255) NOT NULL,
    "args" JSONB,
    "blockNumber" BIGINT NOT NULL,
    "blockHash" VARCHAR(128) NOT NULL,
    "transactionHash" VARCHAR(128) NOT NULL,
    "logIndex" INTEGER NOT NULL,
    "status" "BlockchainEventStatus" NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(2000),
    "processedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockchainEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockchainCursor" (
    "id" UUID NOT NULL,
    "network" VARCHAR(64) NOT NULL,
    "listener" VARCHAR(255) NOT NULL,
    "blockNumber" BIGINT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockchainCursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectedAccount" (
    "id" SERIAL NOT NULL,
    "provider" VARCHAR(255) NOT NULL,
    "providerAccountId" VARCHAR(255) NOT NULL,
    "scope" TEXT,
    "lastLoginAt" TIMESTAMP(3) NOT NULL,
    "userId" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectedAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BlockchainEvent_status_createdAt_idx" ON "BlockchainEvent"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BlockchainEvent_network_listener_transactionHash_logIndex_key" ON "BlockchainEvent"("network", "listener", "transactionHash", "logIndex");

-- CreateIndex
CREATE UNIQUE INDEX "BlockchainCursor_network_listener_key" ON "BlockchainCursor"("network", "listener");

-- CreateIndex
CREATE INDEX "ConnectedAccount_userId_idx" ON "ConnectedAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectedAccount_provider_providerAccountId_key" ON "ConnectedAccount"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_usdcTransfer_key" ON "Order"("usdcTransfer");

-- AddForeignKey
ALTER TABLE "ConnectedAccount" ADD CONSTRAINT "ConnectedAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
