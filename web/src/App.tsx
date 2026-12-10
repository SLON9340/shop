import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AdminBundles } from './admin/AdminBundles';
import { WatchList } from './pages/WatchList';
import { AdminGate } from './admin/AdminGate';
import { AdminActivity, AdminPromotions } from './admin/AdminMarketing';
import { AdminOrderDetail } from './admin/AdminOrderDetail';
import { AdminOrders } from './admin/AdminOrders';
import { AdminProductForm } from './admin/AdminProductForm';
import { AdminProducts } from './admin/AdminProducts';
import { AdminReceiptEditor } from './admin/AdminReceiptEditor';
import { AdminReceipts } from './admin/AdminReceipts';
import { CartProvider } from './cart';
import { Layout } from './components/Layout';
import { Empty } from './components/States';
import { CartPage } from './pages/CartPage';
import { Catalog } from './pages/Catalog';
import { CheckoutPage } from './pages/CheckoutPage';
import { MyOrders } from './pages/MyOrders';
import { OrderDone } from './pages/OrderDone';
import { ProductPage } from './pages/ProductPage';
import { ShopProvider } from './shop';

export function App() {
  return (
    <ShopProvider>
      <CartProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Catalog key="catalog" />} />
              <Route path="clearance" element={<Catalog key="clearance" clearance />} />
              <Route path="product/:id" element={<ProductPage />} />
              <Route path="cart" element={<CartPage />} />
              <Route path="checkout" element={<CheckoutPage />} />
              <Route path="order/done" element={<OrderDone />} />
              <Route path="favorites" element={<WatchList />} />
              <Route path="orders" element={<MyOrders />} />
              <Route path="admin" element={<AdminGate />}>
                <Route index element={<AdminProducts />} />
                <Route path="bundles" element={<AdminBundles />} />
                <Route path="promotions" element={<AdminPromotions />} />
                <Route path="activity" element={<AdminActivity />} />
                <Route path="products/new" element={<AdminProductForm />} />
                <Route path="products/:id" element={<AdminProductForm key="edit" />} />
                <Route path="receipts" element={<AdminReceipts />} />
                <Route path="receipts/:id" element={<AdminReceiptEditor />} />
                <Route path="orders" element={<AdminOrders />} />
                <Route path="orders/:id" element={<AdminOrderDetail />} />
              </Route>
              <Route path="*" element={<Empty icon="🧭" title="Страница не найдена" />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </CartProvider>
    </ShopProvider>
  );
}
