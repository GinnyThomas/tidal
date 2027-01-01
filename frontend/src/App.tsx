import { Route, Routes, Navigate } from 'react-router-dom'
import RegisterPage from './pages/RegisterPage.tsx'
import LoginPage from './pages/LoginPage.tsx'
import ForgotPasswordPage from './pages/ForgotPasswordPage.tsx'
import ResetPasswordPage from './pages/ResetPasswordPage.tsx'
import AccountsPage from './pages/AccountsPage.tsx'
import CategoriesPage from './pages/CategoriesPage.tsx'
import MonthlyPlanView from './pages/MonthlyPlanView.tsx'
import TransactionsPage from './pages/TransactionsPage.tsx'
import SchedulesPage from './pages/SchedulesPage.tsx'
import ChangePasswordPage from './pages/ChangePasswordPage.tsx'
import AnnualView from './pages/AnnualView.tsx'
import SnapshotsPage from './pages/SnapshotsPage.tsx'
import SnapshotPage from './pages/SnapshotPage.tsx'
import BudgetsPage from './pages/BudgetsPage.tsx'
import PromotionsPage from './pages/PromotionsPage.tsx'
import DebtPage from './pages/DebtPage.tsx'
import ImportCsvPage from './pages/ImportCsvPage.tsx'
import BankFeedsPage from './pages/BankFeedsPage.tsx'
import BankFeedCallbackPage from './pages/BankFeedCallbackPage.tsx'
import PrivacyPage from './pages/PrivacyPage.tsx'
import TermsPage from './pages/TermsPage.tsx'
import ProtectedRoute from './components/ProtectedRoute.tsx'
import CatchUpProvider from './components/CatchUpProvider.tsx'
import BankFeedSyncProvider from './components/BankFeedSyncProvider.tsx'

// App defines the route tree only.
// The standalone <h1>Tidal</h1> header has been replaced by the Layout
// component's navigation bar (rendered inside each protected page).
// LoginPage and RegisterPage show the Tidal brand in their own card headers.
// CatchUpProvider wraps the entire route tree so catch-up runs once per
// session, not on every route change. BankFeedSyncProvider is there for the
// same reason: a running bank sync outlives the page that started it.

function App() {
  return (
    <CatchUpProvider>
    <BankFeedSyncProvider>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      {/* /dashboard is the primary view — Monthly Plan */}
      <Route path="/dashboard" element={<ProtectedRoute><MonthlyPlanView /></ProtectedRoute>} />
      <Route path="/plan" element={<ProtectedRoute><MonthlyPlanView /></ProtectedRoute>} />
      <Route path="/accounts" element={<ProtectedRoute><AccountsPage /></ProtectedRoute>} />
      <Route path="/categories" element={<ProtectedRoute><CategoriesPage /></ProtectedRoute>} />
      <Route path="/transactions" element={<ProtectedRoute><TransactionsPage /></ProtectedRoute>} />
      <Route path="/schedules"       element={<ProtectedRoute><SchedulesPage /></ProtectedRoute>} />
      <Route path="/change-password" element={<ProtectedRoute><ChangePasswordPage /></ProtectedRoute>} />
      <Route path="/annual"          element={<ProtectedRoute><AnnualView /></ProtectedRoute>} />
      <Route path="/snapshots"       element={<ProtectedRoute><SnapshotsPage /></ProtectedRoute>} />
      <Route path="/snapshots/:id"   element={<ProtectedRoute><SnapshotPage /></ProtectedRoute>} />
      <Route path="/budgets"         element={<ProtectedRoute><BudgetsPage /></ProtectedRoute>} />
      <Route path="/debt"           element={<ProtectedRoute><DebtPage /></ProtectedRoute>} />
      <Route path="/promotions"     element={<ProtectedRoute><PromotionsPage /></ProtectedRoute>} />
      <Route path="/import-csv"      element={<ProtectedRoute><ImportCsvPage /></ProtectedRoute>} />
      <Route path="/bank-feeds"      element={<ProtectedRoute><BankFeedsPage /></ProtectedRoute>} />
      <Route path="/bank-feeds/callback" element={<ProtectedRoute><BankFeedCallbackPage /></ProtectedRoute>} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
    </BankFeedSyncProvider>
    </CatchUpProvider>
  )
}

export default App
