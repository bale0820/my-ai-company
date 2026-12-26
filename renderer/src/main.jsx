import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Guide from './Guide.jsx';
import './styles.css';

// #guide = 🎮 항상 위에 떠 있는 따라 하기 가이드 창
const isGuide = window.location.hash === '#guide';
createRoot(document.getElementById('root')).render(isGuide ? <Guide /> : <App />);
