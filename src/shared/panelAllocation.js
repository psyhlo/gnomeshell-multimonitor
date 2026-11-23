/**
 * Computes non-overlapping horizontal [x1, x2] bounds for the left, center, and right
 * boxes of a top panel, shifting the center box into unused opposite-side space when
 * either side overflows half of the panel width.
 *
 * @param {object} params
 * @param {number} params.allocWidth
 * @param {number} params.leftNaturalWidth
 * @param {number} params.centerNaturalWidth
 * @param {number} params.rightNaturalWidth
 * @param {number} [params.centerOffset=0]
 * @param {boolean} [params.isRtl=false]
 * @param {boolean} [params.adaptive=true]
 * @returns {{left: {x1: number, x2: number}, center: {x1: number, x2: number}, right: {x1: number, x2: number}}}
 */
export function computePanelBoxAllocation({
    allocWidth,
    leftNaturalWidth,
    centerNaturalWidth,
    rightNaturalWidth,
    centerOffset = 0,
    isRtl = false,
    adaptive = true,
}) {
    const width = Number.isFinite(allocWidth) && allocWidth > 0 ? allocWidth : 0;
    const leftNat = Number.isFinite(leftNaturalWidth) && leftNaturalWidth > 0 ? leftNaturalWidth : 0;
    const centerNat = Number.isFinite(centerNaturalWidth) && centerNaturalWidth > 0 ? centerNaturalWidth : 0;
    const rightNat = Number.isFinite(rightNaturalWidth) && rightNaturalWidth > 0 ? rightNaturalWidth : 0;
    const offset = Number.isFinite(centerOffset) ? centerOffset : 0;

    if (width === 0) {
        return {
            left: { x1: 0, x2: 0 },
            center: { x1: 0, x2: 0 },
            right: { x1: 0, x2: 0 },
        };
    }

    if (!adaptive) {
        const sideWidth = Math.max(0, (width - centerNat + offset) / 2);
        const flooredSide = Math.floor(sideWidth);
        const centerX1 = Math.ceil(sideWidth);
        const center = { x1: centerX1, x2: centerX1 + centerNat };

        if (isRtl) {
            return {
                left: { x1: Math.max(width - Math.min(flooredSide, leftNat), 0), x2: width },
                center,
                right: { x1: 0, x2: Math.min(flooredSide, rightNat) },
            };
        }

        return {
            left: { x1: 0, x2: Math.min(flooredSide, leftNat) },
            center,
            right: { x1: Math.max(width - Math.min(flooredSide, rightNat), 0), x2: width },
        };
    }

    const startNat = isRtl ? rightNat : leftNat;
    const endNat = isRtl ? leftNat : rightNat;

    const s = Math.ceil(startNat);
    const c = Math.ceil(centerNat);
    const e = Math.ceil(endNat);

    let startBox;
    let centerBox;
    let endBox;

    if (s + c + e <= width) {
        startBox = { x1: 0, x2: s };
        endBox = { x1: width - e, x2: width };

        const idealCenterX = Math.ceil((width - c + offset) / 2);
        const minCenterX = s;
        const maxCenterX = width - e - c;
        const centerX = Math.max(minCenterX, Math.min(maxCenterX, idealCenterX));
        centerBox = { x1: centerX, x2: centerX + c };
    } else {
        const centerW = Math.min(c, width);
        const remaining = Math.max(0, width - centerW);
        const half = Math.floor(remaining / 2);

        let startW;
        if (s <= half)
            startW = s;
        else if (e <= half)
            startW = remaining - e;
        else
            startW = half;

        startBox = { x1: 0, x2: startW };
        centerBox = { x1: startW, x2: startW + centerW };
        endBox = { x1: startW + centerW, x2: width };
    }

    if (isRtl) {
        return {
            left: endBox,
            center: centerBox,
            right: startBox,
        };
    }

    return {
        left: startBox,
        center: centerBox,
        right: endBox,
    };
}
