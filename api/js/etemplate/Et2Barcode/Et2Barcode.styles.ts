import {css} from "lit";

export default css`
	:host {
		/* plain black on white, whatever the theme: scanners need the contrast */
		--background-color: white;
		--bar-color: black;
		display: inline-block;
	}

	.barcode {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
		background-color: var(--background-color);
		color: var(--bar-color);
	}

	.barcode__image {
		display: block;
		fill: var(--bar-color);
		shape-rendering: crispEdges;
	}

	.barcode__text {
		margin-top: 0.4em;
		font-family: var(--sl-font-mono);
		font-size: var(--sl-font-size-x-small);
		line-height: 1;
		white-space: nowrap;
	}
`;
