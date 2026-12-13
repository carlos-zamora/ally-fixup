// Known violation: product image without alt text (image-alt).
export default function ProductCard({ name, price, image }) {
  return (
    <article className="product-card">
      <img src={image} width="160" height="120" />
      <h2>{name}</h2>
      <p>{price}</p>
    </article>
  );
}
