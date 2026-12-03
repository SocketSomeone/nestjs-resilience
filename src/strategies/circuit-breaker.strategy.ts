import { catchError, defer, finalize, Observable, of, switchMap, tap, throwError } from 'rxjs';

import { ResilienceStatesManager } from '../resilience.states-manager.js';
import { CircuitOpenedException } from '../exceptions/index.js';
import { CircuitBreakerOptions } from '../interfaces/index.js';
import { TimeoutStrategy } from './timeout.strategy.js';
import { CircuitBreakerStatus } from '../enum/index.js';
import { CacheStrategy } from './cache.strategy.js';
import { BaseCommand } from '../commands/index.js';
import { Strategy } from './base.strategy.js';

interface CircuitBreakerState {
	status: CircuitBreakerStatus;

	succeedsCount: number;

	failuresCount: number;

	openedAt: number;

	lastRequestTimeMs: number;
}

const INITIAL_STATE: CircuitBreakerState = {
	status: CircuitBreakerStatus.Closed,
	openedAt: 0,
	failuresCount: 0,
	succeedsCount: 0,
	lastRequestTimeMs: 0
};

export class CircuitBreakerStrategy extends Strategy<CircuitBreakerOptions> {
	private static readonly DEFAULT_OPTIONS: CircuitBreakerOptions = {
		requestVolumeThreshold: 20,
		sleepWindowInMilliseconds: 5000,
		errorThresholdPercentage: 50,
		rollingWindowInMilliseconds: 20000
	};

	private readonly cacheStrategy = new CacheStrategy(this.options.cachedTimeoutInMilliseconds);

	private readonly timeoutStrategy = new TimeoutStrategy(this.options.timeoutInMilliseconds);

	public constructor(options?: CircuitBreakerOptions) {
		super({ ...CircuitBreakerStrategy.DEFAULT_OPTIONS, ...options });
	}

	public process<T>(observable: Observable<T>, command: BaseCommand, ...args): Observable<T> {
		const statesManager = ResilienceStatesManager.getInstance();
		const key = [this.name, command].join('/');

		return defer(() =>
			statesManager.update<CircuitBreakerState>(key, state => this.admit(state))
		).pipe(
			switchMap(({ status }) => {
				const isProbe = status === CircuitBreakerStatus.HalfOpen;
				let failed = false,
					succeeded = false;

				return this.applyOptions(observable, command, ...args).pipe(
					tap({
						next: () => (succeeded = true),
						error: () => (failed = true),
						complete: () => (succeeded = true)
					}),
					finalize(() => {
						// A cancelled request says nothing about the health of the service
						if (!succeeded && !failed) {
							return;
						}

						statesManager
							.update<CircuitBreakerState>(key, state =>
								this.record(state, failed, isProbe)
							)
							.catch(error => this.logger.warn(`Failed to save state: ${error}`));
					})
				);
			}),
			catchError(error => this.getFallbackOrThrowError<T>(error))
		);
	}

	private applyOptions<T>(
		observable: Observable<T>,
		command: BaseCommand,
		...args
	): Observable<T> {
		if (this.options.cachedTimeoutInMilliseconds) {
			observable = this.cacheStrategy.process(observable, command, ...args);
		}

		if (this.options.timeoutInMilliseconds) {
			observable = this.timeoutStrategy.process(observable);
		}

		return observable;
	}

	private admit(state = INITIAL_STATE): CircuitBreakerState {
		const { rollingWindowInMilliseconds, sleepWindowInMilliseconds } = this.options;
		const now = Date.now();
		const next = { ...state, lastRequestTimeMs: now };

		if (
			rollingWindowInMilliseconds &&
			now >= state.lastRequestTimeMs + rollingWindowInMilliseconds
		) {
			next.failuresCount = 0;
			next.succeedsCount = 0;
		}

		if (state.status === CircuitBreakerStatus.Closed) {
			return next;
		}

		if (state.openedAt + sleepWindowInMilliseconds! > now) {
			throw new CircuitOpenedException();
		}

		// Only this request goes through. If it never settles, the next one is let in after the sleep window
		return { ...next, status: CircuitBreakerStatus.HalfOpen, openedAt: now };
	}

	private record(state = INITIAL_STATE, failed: boolean, isProbe: boolean): CircuitBreakerState {
		if (isProbe) {
			return failed ? this.open(state) : this.close(state);
		}

		if (state.status !== CircuitBreakerStatus.Closed) {
			return state;
		}

		const failuresCount = state.failuresCount + (failed ? 1 : 0);
		const succeedsCount = state.succeedsCount + (failed ? 0 : 1);
		const total = failuresCount + succeedsCount;

		if (total < this.options.requestVolumeThreshold!) {
			return { ...state, failuresCount, succeedsCount };
		}

		return (failuresCount / total) * 100 >= this.options.errorThresholdPercentage!
			? this.open(state)
			: this.close(state);
	}

	private open(state: CircuitBreakerState): CircuitBreakerState {
		return {
			...state,
			status: CircuitBreakerStatus.Open,
			openedAt: Date.now(),
			failuresCount: 0,
			succeedsCount: 0
		};
	}

	private close(state: CircuitBreakerState): CircuitBreakerState {
		return { ...INITIAL_STATE, lastRequestTimeMs: state.lastRequestTimeMs };
	}

	private getFallbackOrThrowError<T>(error: Error): Observable<T> {
		if (this.options.fallback) {
			return of(this.options.fallback(error));
		}

		return throwError(() => error);
	}
}
