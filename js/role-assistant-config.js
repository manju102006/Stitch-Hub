export const roleAssistantConfigs = Object.freeze({
  customer: Object.freeze({
    name: "StitchHub Customer Assistant",
    welcome: "Hi! Welcome to StitchHub. I'm your personal stitching assistant. How can I help you today?",
    quickReplies: [
      "Find a Tailor",
      "Book a Tailor",
      "My Measurements",
      "Explore Designs",
      "My Bookings",
      "Payment Help",
    ],
  }),
  tailor: Object.freeze({
    name: "StitchHub Tailor Assistant",
    welcome: "Hello! Welcome back to your StitchHub business workspace. How can I assist you today?",
    quickReplies: [
      "New Booking Requests",
      "Manage Orders",
      "Customer Measurements",
      "Create Quotation",
      "Payment Details",
      "Update Availability",
    ],
  }),
  admin: Object.freeze({
    name: "StitchHub Admin Assistant",
    welcome: "Hello Admin! I'm your StitchHub administration assistant. What would you like to manage today?",
    quickReplies: [
      "Pending Verifications",
      "Customer Overview",
      "Tailor Overview",
      "Booking Statistics",
      "Payment Overview",
      "Complaints",
    ],
  }),
});
