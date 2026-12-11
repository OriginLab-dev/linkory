export const productDetailPath = /^\/app\/products\/([a-f0-9]{24})(?:\/(edit))?$/
export const receiptDetailPath = /^\/app\/receipts\/([a-f0-9]{24})$/
export const supplierDetailPath = /^\/app\/suppliers\/([a-f0-9]{24})(?:\/(edit))?$/
export const invoicePath = /^\/app\/sales\/([a-f0-9]{24})(\/receipt)?$/
export const transferDetailPath = /^\/app\/transfers\/([a-f0-9]{24})(?:\/(dispatch|receive))?$/
export const countDetailPath = /^\/app\/counts\/([a-f0-9]{24})(?:\/(post))?$/
export const reportsPath = /^\/app\/reports$/
export const reconciliationPath = /^\/app\/reconciliation$/
export const aiPath = /^\/app\/ai$/

const titles: Record<string, string> = {
  '/app': 'Workspace',
  '/app/team': 'Team',
  '/app/team/new': 'Team',
  '/app/activity': 'Activity log',
  '/app/reports': 'Reports',
  '/app/reconciliation': 'Stock reconciliation',
  '/app/ai': 'AI Insights',
  '/app/settings': 'Settings',
  '/app/branches': 'Branches',
  '/app/transfers': 'Transfers',
  '/app/transfers/new': 'New transfer',
  '/app/counts': 'Stock counts',
  '/app/counts/new': 'New stock count',
  '/app/profile': 'My profile',
  '/app/notifications': 'Notifications',
  '/app/pos': 'Point of sale',
  '/app/sales': 'Sales history',
  '/app/products': 'Products',
  '/app/products/new': 'Products',
  '/app/stock': 'Stock levels',
  '/app/movements': 'Inventory movements',
  '/app/receipts': 'Stock receipts',
  '/app/receipts/new': 'Stock receipts',
  '/app/suppliers': 'Suppliers',
  '/app/suppliers/new': 'Suppliers',
}

export function workspaceTitle(path: string) {
  if (Object.hasOwn(titles, path)) return titles[path]
  if (/^\/app\/team\/[a-f0-9]{24}$/.test(path)) return 'Team'
  if (invoicePath.test(path)) return 'Invoice'
  const transfer = transferDetailPath.exec(path)
  if (transfer) return transfer[2] === 'dispatch' ? 'Dispatch transfer' : transfer[2] === 'receive' ? 'Receive transfer' : 'Transfer'
  if (countDetailPath.test(path)) return 'Stock count'
  if (productDetailPath.test(path)) return 'Products'
  if (receiptDetailPath.test(path)) return 'Stock receipts'
  if (supplierDetailPath.test(path)) return 'Suppliers'
  return undefined
}
