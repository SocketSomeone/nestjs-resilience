import { Cache, createCache } from 'cache-manager';
import { Inject, Optional } from '@nestjs/common';

import { MODULE_OPTIONS_TOKEN } from './resilience.module-definition.js';
import { ResilienceModuleOptions } from './interfaces/index.js';

interface StateUpdate {
	apply: (state: any) => any;
	reject: (error: unknown) => void;
}

export class ResilienceStatesManager {
	private static readonly PREFIX = 'nestjs-resilience/';

	private static instance: ResilienceStatesManager;

	public static getInstance(): ResilienceStatesManager {
		if (!ResilienceStatesManager.instance) {
			return new ResilienceStatesManager();
		}

		return ResilienceStatesManager.instance;
	}

	public readonly cache: Cache;

	private readonly updates = new Map<string, { jobs: StateUpdate[]; done: Promise<void> }>();

	public constructor(
		@Optional()
		@Inject(MODULE_OPTIONS_TOKEN)
		public readonly options?: ResilienceModuleOptions
	) {
		ResilienceStatesManager.instance = this;
		const stores = options?.stores ?? [];

		if (options?.store) {
			stores.push(options.store);
		}

		this.cache = createCache({ stores });
	}

	public async del(key: string): Promise<boolean> {
		return this.cache.del(ResilienceStatesManager.PREFIX + key);
	}

	public async get<T>(key: string): Promise<T> {
		await this.updates.get(key)?.done;

		return (await this.cache.get<T>(ResilienceStatesManager.PREFIX + key))!;
	}

	public async reset(): Promise<boolean> {
		return this.cache.clear();
	}

	public async set<T>(key: string, value: T, ttl?: number): Promise<T> {
		return this.cache.set(ResilienceStatesManager.PREFIX + key, value, ttl);
	}

	public async wrap<T>(
		key: string,
		fn: () => Promise<T>,
		ttl?: number | ((value: T) => number)
	): Promise<T> {
		key = ResilienceStatesManager.PREFIX + key;

		return this.cache.wrap(key, fn, ttl);
	}

	/**
	 * Changes a state without losing concurrent changes made by this process.
	 * Updates that arrive while the store is busy are applied together.
	 * If `fn` throws, the state stays the same and the returned promise rejects.
	 */
	public update<T>(key: string, fn: (state: T | undefined) => T): Promise<T> {
		return new Promise((resolve, reject) => {
			const job: StateUpdate = {
				apply: state => {
					try {
						const next = fn(state);
						resolve(next);
						return next;
					} catch (error) {
						reject(error);
						return state;
					}
				},
				reject
			};
			const active = this.updates.get(key);

			if (active) {
				active.jobs.push(job);
				return;
			}

			const jobs = [job];
			this.updates.set(key, { jobs, done: this.flush(key, jobs) });
		});
	}

	private async flush(key: string, jobs: StateUpdate[]): Promise<void> {
		const cacheKey = ResilienceStatesManager.PREFIX + key;

		while (jobs.length > 0) {
			const batch = jobs.splice(0);

			try {
				const current = await this.cache.get(cacheKey);
				const next = batch.reduce((state, { apply }) => apply(state), current);

				if (next !== current) {
					await this.cache.set(cacheKey, next);
				}
			} catch (error) {
				// Updates that already have a result are not affected by a failed write
				batch.forEach(({ reject }) => reject(error));
			}
		}

		this.updates.delete(key);
	}
}
