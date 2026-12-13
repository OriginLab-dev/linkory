import type { Highlight } from './auth-ui'

export const steps: Highlight[] = [
  { title: 'Create your shop', description: 'Register as the owner, enter your business details, and get a shop code for staff sign-in.', icon: 'shop', color: 'blue' },
  { title: 'Add products and stock', description: 'Set prices, add barcodes or variants, and record how much stock you have on hand.', icon: 'box', color: 'teal' },
  { title: 'Make your first sale', description: 'Search or scan items at the register, confirm payment, and issue a receipt.', icon: 'cart', color: 'blue' },
]

export const shops: Highlight[] = [
  { title: 'Grocery & general retail', description: 'Track items by pack, piece, or weight.', icon: 'box', color: 'teal' },
  { title: 'Electrical & electronics', description: 'Record brands, model numbers, and product details.', icon: 'bolt', color: 'violet' },
  { title: 'Clothing & footwear', description: 'Track quantities for each size, color, and style.', icon: 'tag', color: 'blue' },
  { title: 'Other retail', description: 'Create your own categories and units.', icon: 'shop', color: 'amber' },
]

export const features: Highlight[] = [
  { title: 'Track stock movement', description: 'Find the delivery, sale, or return that changed a stock balance.', icon: 'truck', color: 'teal' },
  { title: 'Give staff the right access', description: 'Set which workers can sell, receive stock, or view their own sales.', icon: 'people', color: 'blue' },
  { title: 'See how your shop is doing', description: 'Review top sellers, busy periods, and stock that needs attention.', icon: 'sparkle', color: 'violet' },
]