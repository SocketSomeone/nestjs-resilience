import { Strategy } from '../strategies/index.js';

export type TypedHandlerDescriptor<T> = (
	target: object,
	propertyKey: string | symbol,
	descriptor: TypedPropertyDescriptor<(...args: any[]) => T>
) => TypedPropertyDescriptor<(...args: any[]) => T> | void;

interface CommandMetadata {
	baseClass: any;
	strategies: Strategy[];
	className: string;
	propertyKey: string | symbol;
}

const cache = new WeakMap<any, Record<string | symbol, any>>();

export function BaseResilienceDecorator(baseClass: any, strategies: Strategy[]) {
	return (target: any, propertyKey: string | symbol, descriptor: PropertyDescriptor) => {
		const originalMethod = descriptor.value;

		descriptor.value = function (...args: any[]) {
			const command = getOrCreateCommand(this, originalMethod, {
				baseClass,
				strategies,
				className: target.constructor.name,
				propertyKey
			});

			return command.execute(...args);
		};

		// Keep metadata set by decorators placed below this one
		for (const key of Reflect.getOwnMetadataKeys(originalMethod)) {
			Reflect.defineMetadata(
				key,
				Reflect.getOwnMetadata(key, originalMethod),
				descriptor.value
			);
		}

		return descriptor;
	};
}

function getOrCreateCommand(instance: any, method: any, metadata: CommandMetadata) {
	const resiliencyCommands = cache.get(instance) ?? {};

	if (!resiliencyCommands[metadata.propertyKey]) {
		class Command extends metadata.baseClass {
			public run = method.bind(instance);

			public constructor() {
				super(metadata.strategies, metadata.className, metadata.propertyKey);
			}
		}

		resiliencyCommands[metadata.propertyKey] = new Command();
		cache.set(instance, resiliencyCommands);
	}

	return resiliencyCommands[metadata.propertyKey];
}
