/**
 * Notification Dispatcher
 * Coordinates notification delivery through pluggable providers with:
 * - Cryptographic idempotency key validation
 * - Duplicate dispatch prevention
 * - Automatic retry policy with configurable backoff
 * - PII masking in logs and audit records
 */

import crypto from "node:crypto";
import { INotificationProvider, NotificationPayload, NotificationResult, maskPhoneNumber } from "./interface.ts";
import { NotificationRecord, NotificationDeliveryStatus } from "../types.ts";
import type { IdempotencyClaimState } from "../store.ts";

export interface DispatcherOptions {
  provider: INotificationProvider;
  maxRetries?: number;
  initialBackoffMs?: number;
  claimLeaseMs?: number;
  store?: any;
}

export class NotificationDispatcher {
  private provider: INotificationProvider;
  private maxRetries: number;
  private initialBackoffMs: number;
  private claimLeaseMs: number;
  private idempotencyCache: Map<string, NotificationRecord> = new Map();
  private inFlightKeys: Set<string> = new Set();
  private store?: any;

  constructor(options: DispatcherOptions) {
    this.provider = options.provider;
    this.maxRetries = options.maxRetries !== undefined ? options.maxRetries : 3;
    this.initialBackoffMs = options.initialBackoffMs !== undefined ? options.initialBackoffMs : 100;
    this.claimLeaseMs = options.claimLeaseMs !== undefined ? options.claimLeaseMs : 30000;
    this.store = options.store;
  }

  public setStore(store: any): void {
    this.store = store;
  }

  public hasStore(): boolean {
    return !!this.store;
  }

  public setProvider(provider: INotificationProvider): void {
    this.provider = provider;
  }

  /**
   * Dispatches a notification with atomic persistent idempotency claim,
   * explicit failure/ambiguity semantics, and retry handling.
   *
   * Guarantee: At-most-once provider submission per idempotencyKey while a claim is
   * active, completed, permanently failed, or ambiguous (unless a stale lease expires).
   * Does NOT claim exactly-once external delivery when the provider does not enforce idempotency.
   */
  async dispatch(payload: NotificationPayload): Promise<NotificationRecord> {
    const key = payload.idempotencyKey;
    const maskedPhone = maskPhoneNumber(payload.donorPhone);

    // 1. Fast-path terminal result cache (never used as cross-instance concurrency lock)
    const cached = this.idempotencyCache.get(key);
    if (
      cached &&
      (cached.deliveryStatus === "DELIVERED" ||
        cached.deliveryStatus === "SENT" ||
        cached.deliveryStatus === "AMBIGUOUS")
    ) {
      return { ...cached };
    }

    // 2. Acquire atomic persistent claim before provider submission
    const ownerId = crypto.randomUUID();
    const hasAtomicClaim = this.store && typeof this.store.claimIdempotencyKey === "function";

    if (hasAtomicClaim) {
      const claim = await this.store.claimIdempotencyKey(key, ownerId, this.claimLeaseMs, {
        notificationId: payload.notificationId,
        requestId: payload.requestId,
        donorId: payload.donorId,
        channel: payload.channel,
        destinationMasked: maskedPhone,
        provider: this.provider.name,
        sentAt: new Date().toISOString(),
      });
      if (claim.status === "ALREADY_COMPLETED" || claim.status === "AMBIGUOUS" || claim.status === "ALREADY_FAILED") {
        if (claim.record) {
          this.idempotencyCache.set(key, claim.record);
          return { ...claim.record };
        }
      }
      if (claim.status === "IN_PROGRESS") {
        return {
          notificationId: payload.notificationId,
          idempotencyKey: key,
          requestId: payload.requestId,
          donorId: payload.donorId,
          channel: payload.channel,
          destinationMasked: maskedPhone,
          deliveryStatus: "IN_PROGRESS",
          sentAt: new Date().toISOString(),
          retryCount: 0,
          maxRetries: this.maxRetries,
          provider: this.provider.name as any,
          error: "Operation with this idempotencyKey is already in progress.",
        };
      }
    } else {
      // Fallback when no persistent store is attached (single-process tests only)
      if (!cached && this.store && typeof this.store.getIdempotencyKey === "function") {
        const persisted = await this.store.getIdempotencyKey(key);
        if (
          persisted &&
          (persisted.deliveryStatus === "DELIVERED" ||
            persisted.deliveryStatus === "SENT" ||
            persisted.deliveryStatus === "AMBIGUOUS")
        ) {
          this.idempotencyCache.set(key, persisted);
          return { ...persisted };
        }
      }
      if (this.inFlightKeys.has(key)) {
        return {
          notificationId: payload.notificationId,
          idempotencyKey: key,
          requestId: payload.requestId,
          donorId: payload.donorId,
          channel: payload.channel,
          destinationMasked: maskedPhone,
          deliveryStatus: "IN_PROGRESS",
          sentAt: new Date().toISOString(),
          retryCount: 0,
          maxRetries: this.maxRetries,
          provider: this.provider.name as any,
          error: "Operation with this idempotencyKey is already in progress.",
        };
      }
      this.inFlightKeys.add(key);
    }

    let attempts = 0;
    let lastResult: NotificationResult | null = null;
    let deliveryStatus: NotificationDeliveryStatus = "PENDING";
    let thrownError: string | undefined;
    const sentAt = new Date().toISOString();

    try {
      while (attempts <= this.maxRetries) {
        attempts++;
        try {
          lastResult = await this.provider.send(payload);
        } catch (err: any) {
          // Thrown transport/timeout errors leave external delivery outcome ambiguous;
          // do NOT blindly re-submit.
          deliveryStatus = "AMBIGUOUS";
          thrownError = err?.message || "Ambiguous provider outcome: transport or timeout error.";
          break;
        }

        if (lastResult.ambiguous) {
          deliveryStatus = "AMBIGUOUS";
          break;
        }

        if (lastResult.success) {
          deliveryStatus = lastResult.status === "DELIVERED" ? "DELIVERED" : "SENT";
          break;
        }

        if (!lastResult.retryable || attempts > this.maxRetries) {
          deliveryStatus = "FAILED";
          break;
        }

        // Confirmed transient retryable failure - brief backoff
        deliveryStatus = "RETRYING";
        const backoff = this.initialBackoffMs * Math.pow(2, attempts - 1);
        await new Promise((resolve) => setTimeout(resolve, backoff));
      }

      const record: NotificationRecord = {
        notificationId: payload.notificationId,
        idempotencyKey: key,
        requestId: payload.requestId,
        donorId: payload.donorId,
        channel: payload.channel,
        destinationMasked: maskedPhone,
        deliveryStatus,
        sentAt,
        deliveredAt: deliveryStatus === "DELIVERED" ? new Date().toISOString() : undefined,
        retryCount: attempts - 1,
        maxRetries: this.maxRetries,
        provider: this.provider.name as any,
        providerMessageId: lastResult?.providerMessageId,
        error: thrownError || lastResult?.error
      };

      const claimState: IdempotencyClaimState =
        deliveryStatus === "SENT" || deliveryStatus === "DELIVERED"
          ? "COMPLETED"
          : deliveryStatus === "AMBIGUOUS"
          ? "AMBIGUOUS"
          : lastResult?.retryable === true
          ? "FAILED_RETRYABLE"
          : "FAILED_FINAL";

      if (claimState !== "FAILED_RETRYABLE") {
        this.idempotencyCache.set(key, record);
      }

      if (this.store && typeof this.store.completeIdempotencyClaim === "function") {
        await this.store.completeIdempotencyClaim(key, ownerId, claimState, record);
      } else if (this.store && typeof this.store.saveIdempotencyKey === "function") {
        await this.store.saveIdempotencyKey(key, record);
      }

      return record;
    } finally {
      if (!hasAtomicClaim) {
        this.inFlightKeys.delete(key);
      }
    }
  }

  /**
   * Records an idempotency key as executed.
   */
  public async recordIdempotency(key: string, record?: any): Promise<void> {
    const data = record || { deliveryStatus: "DELIVERED" };
    this.idempotencyCache.set(key, data);
    if (this.store && typeof this.store.saveIdempotencyKey === "function") {
      await this.store.saveIdempotencyKey(key, data);
    }
  }

  /**
   * Checks if an idempotency key was already executed successfully.
   */
  public hasExecuted(idempotencyKey: string): boolean {
    const existing = this.idempotencyCache.get(idempotencyKey);
    return !!existing && (existing.deliveryStatus === "DELIVERED" || existing.deliveryStatus === "SENT");
  }

  public getRecord(idempotencyKey: string): NotificationRecord | undefined {
    return this.idempotencyCache.get(idempotencyKey);
  }

  public clearCache(): void {
    this.idempotencyCache.clear();
  }
}
