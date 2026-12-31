import { css, type FC } from "dreamland/core";

import getAppSizes, {
	type AppBundleSize,
} from "../../util/app-bundle-size/index.ts";
import {
	getFrameworkInfo,
	type FrameworkInfo,
	type FrameworkSize,
} from "../../util/framework-info.ts";

let format = (bytes: number) => (bytes / 1024).toFixed(1);

export function Size(
	this: FC<
		{ module: keyof FrameworkInfo; kind: keyof FrameworkSize },
		{ size: string }
	>
) {
	this.size = "";
	this.cx.load = async () => ({
		size: (await getFrameworkInfo())[this.module][this.kind],
	});

	return <span>{use(this.size)}</span>;
}

export function BundleSize(this: FC<{}, { frameworks: AppBundleSize[] }>) {
	this.frameworks = [];
	this.cx.load = async () => ({
		frameworks: (await getAppSizes()).sort((a, b) => a.brotli - b.brotli),
	});

	return (
		<div>
			{use(this.frameworks).map((frameworks) =>
				frameworks.map(({ name, bundle, brotli }) => (
					<>
						<div class="name">{name}</div>
						<div
							class="bar"
							class:dreamland={name === "dreamland"}
							style={{
								"--size": brotli / frameworks[frameworks.length - 1].brotli,
							}}
						/>
						<div class="value">
							{format(brotli)}kb <span>{format(bundle)}kb min</span>
						</div>
					</>
				))
			)}
		</div>
	);
}
BundleSize.style = css`
	:scope {
		display: grid;
		grid-template-columns: min-content 1fr auto;
		grid-auto-rows: 1.5rem;
		gap: 0.5rem 1rem;

		align-items: center;
	}

	.name {
		white-space: nowrap;
	}

	.bar {
		width: max(3px, var(--size) * 100%);
		height: 100%;

		background: var(--bg-3);
		border-radius: 0.25rem;

		justify-self: start;
	}

	.dreamland {
		background: var(--accent);
	}

	.value {
		white-space: nowrap;
	}

	.value span {
		opacity: 0.6;
	}
`;
