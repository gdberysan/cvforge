import { BRAND } from '@/lib/brand'

/** The product's name as the landing sets it: heavy, tight; "rumbo" in lowercase. */
export function BrandWord() {
  return <span className="brand-word is-lower">{BRAND}</span>
}
