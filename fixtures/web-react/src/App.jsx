import Header from "./components/Header.jsx";
import Home from "./pages/Home.jsx";
import Checkout from "./pages/Checkout.jsx";

// Minimal path router so the fixture has no router dependency.
const routes = { "/": Home, "/checkout": Checkout };

export default function App() {
  const Page = routes[window.location.pathname] ?? Home;
  return (
    <>
      <Header />
      <main>
        <Page />
      </main>
    </>
  );
}
