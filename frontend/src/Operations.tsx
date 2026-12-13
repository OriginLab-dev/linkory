import { productDetailPath, receiptDetailPath, supplierDetailPath } from './workspace-routes'
import { WorkspaceNotFound } from './WorkspaceNotFound'
import { AccessDenied } from './WorkerOverview'
import { ProductList, ProductForm, ProductDetail } from './Products'
import { StockPage, MovementsPage } from './StockLevels'
import { ReceiptList, ReceiptForm, ReceiptDetail } from './Receipts'
import { SupplierList, SupplierForm, SupplierDetail } from './Suppliers'
import type { Workspace } from './auth'

export default function OperationsPage({ path, session, locationId }: { path: string; session: Workspace; locationId: string }) {
  const isOwner = session.membership.role === 'owner'
  const canReceive = isOwner || session.membership.permissions.receiveStock === true
  const canSeeCosts = isOwner || session.membership.permissions.viewCosts === true
  const canAdjust = session.membership.permissions.adjustStock === true
  if (path === '/app/products') return <ProductList canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} />
  if (path === '/app/products/new') return isOwner ? <ProductForm locationId={locationId} /> : <AccessDenied />
  if (path === '/app/stock') return <StockPage canCount={isOwner || canAdjust} canAdjust={canAdjust} canReceive={canReceive} locationId={locationId} />
  if (path === '/app/movements') return <MovementsPage locationId={locationId} canReceive={canReceive} showTransfers={session.shop.locationCount > 1 && (canReceive || canAdjust)} />
  if (path === '/app/receipts') return canReceive ? <ReceiptList canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  if (path === '/app/receipts/new') return canReceive ? <ReceiptForm canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  if (path === '/app/suppliers') return canReceive || isOwner ? <SupplierList canManage={isOwner} /> : <AccessDenied />
  if (path === '/app/suppliers/new') return isOwner ? <SupplierForm /> : <AccessDenied />
  const productMatch = productDetailPath.exec(path)
  if (productMatch) {
    if (productMatch[2] === 'edit') return isOwner ? <ProductForm productId={productMatch[1]} locationId={locationId} /> : <AccessDenied />
    return <ProductDetail productId={productMatch[1]!} canManage={isOwner} canAdjust={canAdjust} canSeeCosts={canSeeCosts} canReceive={canReceive} locationId={locationId} />
  }
  const receiptMatch = receiptDetailPath.exec(path)
  if (receiptMatch) return canReceive ? <ReceiptDetail receiptId={receiptMatch[1]!} canSeeCosts={canSeeCosts} /> : <AccessDenied />
  const supplierMatch = supplierDetailPath.exec(path)
  if (supplierMatch) {
    if (supplierMatch[2] === 'edit') return isOwner ? <SupplierForm supplierId={supplierMatch[1]} /> : <AccessDenied />
    return canReceive || isOwner ? <SupplierDetail supplierId={supplierMatch[1]!} canManage={isOwner} canSeeCosts={canSeeCosts} locationId={locationId} /> : <AccessDenied />
  }
  return <WorkspaceNotFound />
}