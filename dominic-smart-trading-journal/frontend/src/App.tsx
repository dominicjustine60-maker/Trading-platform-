import type { ReactElement } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import Accounts from "./pages/Accounts";
import Analytics from "./pages/Analytics";
import Auth from "./pages/Auth";
import Calendar from "./pages/Calendar";
import Connections from "./pages/Connections";
import Daily from "./pages/Daily";
import Dashboard from "./pages/Dashboard";
import History from "./pages/History";
import Live from "./pages/Live";
import Notifications from "./pages/Notifications";
import Reports from "./pages/Reports";
import Risk from "./pages/Risk";
import Settings from "./pages/Settings";
import { getToken } from "./lib/api";

const RequireAuth = ({ children }: { children: ReactElement }) =>
  getToken() ? children : <Navigate to="/login" replace />;

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Auth />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route index element={<Dashboard />} />
        <Route path="connections" element={<Connections />} />
        <Route path="accounts" element={<Accounts />} />
        <Route path="live" element={<Live />} />
        <Route path="history" element={<History />} />
        <Route path="daily" element={<Daily />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="calendar" element={<Calendar />} />
        <Route path="risk" element={<Risk />} />
        <Route path="reports" element={<Reports />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="settings" element={<Settings />} />
      </Route>
    </Routes>
  );
}
