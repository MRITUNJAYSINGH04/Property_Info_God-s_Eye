/* src/index.tsx - Root Application Entry Point */
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import Dashboard from './Dashboard';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import './index.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);
root.render(
  <Router>
    <Routes>
      <Route path="/" element={<App />} />
      <Route path="/dashboard" element={<Dashboard />} />
      <Route path="/property/:id" element={<PropertyDetail />} />
    </Routes>
  </Router>
);

/* Property Detail Component (simplified) */
function PropertyDetail() {
  const { id } = useParams();
  const [property, setProperty] = useState(null);
  
  useEffect(() => {
    fetch(`/api/properties/${id}`)
      .then(res => res.json())
      .then(setProperty);
  }, [id]);
  
  if (!property) return <div>Loading property...</div>;
  
  return (
    <div className="property-detail">
      <h2>{property.name}</h2>
      <p>Type: {property.property_type}</p>
      <p>Location: {property.latitude}, {property.longitude}</p>
      <p>Source: {property.source}</p>
      {/* Full property drawer content would go here */}
    </div>
  );
}