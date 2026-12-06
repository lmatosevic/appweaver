-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('pending', 'requiresAction', 'processing', 'authorized', 'succeeded', 'failed', 'canceled');

-- CreateEnum
CREATE TYPE "PaymentCaptureMethod" AS ENUM ('automatic', 'manual');

-- CreateEnum
CREATE TYPE "PaymentTransactionType" AS ENUM ('authorization', 'capture', 'charge', 'refund', 'dispute');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('pending', 'succeeded', 'failed', 'canceled', 'won', 'lost');

-- CreateEnum
CREATE TYPE "PaymentEventStatus" AS ENUM ('pending', 'delivered', 'failed');

-- CreateEnum
CREATE TYPE "PaymentWebhookEventStatus" AS ENUM ('received', 'processed', 'failed', 'ignored');

-- CreateTable
CREATE TABLE "PaymentCustomer" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "providerCustomerId" VARCHAR(255) NOT NULL,
    "userId" VARCHAR(255),
    "email" VARCHAR(320),
    "name" VARCHAR(255),
    "locale" VARCHAR(16),
    "defaultPaymentMethodId" VARCHAR(255),
    "deletedAtProvider" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "providerPaymentMethodId" VARCHAR(255) NOT NULL,
    "userId" VARCHAR(255),
    "type" VARCHAR(64) NOT NULL,
    "brand" VARCHAR(64),
    "last4" VARCHAR(4),
    "expMonth" INTEGER,
    "expYear" INTEGER,
    "fingerprint" VARCHAR(255),
    "country" VARCHAR(2),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "customerId" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "providerPaymentId" VARCHAR(255),
    "providerCheckoutId" VARCHAR(255),
    "status" "PaymentStatus" NOT NULL DEFAULT 'pending',
    "amount" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amountCaptured" BIGINT NOT NULL DEFAULT 0,
    "amountRefunded" BIGINT NOT NULL DEFAULT 0,
    "captureMethod" "PaymentCaptureMethod" NOT NULL DEFAULT 'automatic',
    "disputed" BOOLEAN NOT NULL DEFAULT false,
    "livemode" BOOLEAN NOT NULL DEFAULT false,
    "userId" VARCHAR(255),
    "email" VARCHAR(320),
    "paymentMethodId" VARCHAR(255),
    "description" VARCHAR(1000),
    "reference" VARCHAR(255),
    "referenceType" VARCHAR(255),
    "idempotencyKey" VARCHAR(255),
    "failureCode" VARCHAR(255),
    "failureMessage" VARCHAR(1000),
    "receiptUrl" VARCHAR(2048),
    "metadata" JSONB,
    "paidAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "customerId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTransaction" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "providerTransactionId" VARCHAR(255) NOT NULL,
    "userId" VARCHAR(255),
    "type" "PaymentTransactionType" NOT NULL,
    "status" "PaymentTransactionStatus" NOT NULL,
    "amount" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "fee" BIGINT,
    "reason" VARCHAR(255),
    "failureReason" VARCHAR(1000),
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "paymentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentEvent" (
    "id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "status" "PaymentEventStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "userId" VARCHAR(255),
    "paymentId" VARCHAR(255),
    "transactionId" VARCHAR(255),
    "paymentMethodId" VARCHAR(255),
    "subscriptionId" VARCHAR(255),
    "invoiceId" VARCHAR(255),
    "lastError" VARCHAR(2000),
    "deliveredAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentWebhookEvent" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "providerEventId" VARCHAR(255) NOT NULL,
    "type" VARCHAR(255) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "status" "PaymentWebhookEventStatus" NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "livemode" BOOLEAN NOT NULL DEFAULT false,
    "lastError" VARCHAR(2000),
    "payload" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentCustomer_userId_provider_idx" ON "PaymentCustomer"("userId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentCustomer_provider_providerCustomerId_key" ON "PaymentCustomer"("provider", "providerCustomerId");

-- CreateIndex
CREATE INDEX "PaymentMethod_userId_provider_idx" ON "PaymentMethod"("userId", "provider");

-- CreateIndex
CREATE INDEX "PaymentMethod_customerId_idx" ON "PaymentMethod"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentMethod_provider_providerPaymentMethodId_key" ON "PaymentMethod"("provider", "providerPaymentMethodId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Payment_userId_createdAt_idx" ON "Payment"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_referenceType_reference_idx" ON "Payment"("referenceType", "reference");

-- CreateIndex
CREATE INDEX "Payment_provider_providerCheckoutId_idx" ON "Payment"("provider", "providerCheckoutId");

-- CreateIndex
CREATE INDEX "Payment_customerId_idx" ON "Payment"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_provider_providerPaymentId_key" ON "Payment"("provider", "providerPaymentId");

-- CreateIndex
CREATE INDEX "PaymentTransaction_userId_occurredAt_idx" ON "PaymentTransaction"("userId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "PaymentTransaction_paymentId_idx" ON "PaymentTransaction"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_provider_type_providerTransactionId_key" ON "PaymentTransaction"("provider", "type", "providerTransactionId");

-- CreateIndex
CREATE INDEX "PaymentEvent_status_createdAt_idx" ON "PaymentEvent"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentEvent_paymentId_idx" ON "PaymentEvent"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentEvent_subscriptionId_idx" ON "PaymentEvent"("subscriptionId");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_status_createdAt_idx" ON "PaymentWebhookEvent"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentWebhookEvent_provider_providerEventId_key" ON "PaymentWebhookEvent"("provider", "providerEventId");

-- AddForeignKey
ALTER TABLE "PaymentMethod" ADD CONSTRAINT "PaymentMethod_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "PaymentCustomer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "PaymentCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
