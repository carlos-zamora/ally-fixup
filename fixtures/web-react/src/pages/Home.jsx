import ProductCard from "../components/ProductCard.jsx";

const products = [
  { name: "Blue mug", price: "12 EUR", image: "/mug.svg" },
  { name: "Red mug", price: "12 EUR", image: "/mug.svg" },
];

export default function Home() {
  return (
    <>
      <h1>Products</h1>
      {products.map((p) => (
        <ProductCard key={p.name} {...p} />
      ))}
    </>
  );
}
