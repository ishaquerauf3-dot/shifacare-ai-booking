import './globals.css';
export const metadata = { title: 'ShifaCare Family Clinic - AI Booking Assistant', description: 'Book, move or cancel clinic appointments by chatting.' };
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
