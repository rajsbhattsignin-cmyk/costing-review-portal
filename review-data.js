// Starter review payload modeled after your costing_session.json structure.
// In a later step, your relay/WPF flow will populate live reviews dynamically.
window.INITIAL_REVIEWS = [
  {
    reviewId: "96c819d3-0fe8-48aa-b010-a0955c8e2530",
    projectName: "Q26-199 - CIBC - 123 Commerce Valley, Markham L1, 2 - Refresh",
    marginPercent: 18,
    status: "pending", // "pending" | "approved" | "changes_requested"
    overallComment: "",
    products: [
      {
        id: "CPT1",
        tag: "CPT1",
        description: "CPT1, Mohawk | Carpet Tile, STYLE GOES HERE, COLOUR IS BLUE, 24\" x 24\", Notes: INSTALL VERTICAL ASHLAR",
        unit: "SY",
        takeoffQty: 100,
        wasteRatio: 0.15,
        netArea: 85,
        moqBoxMultiple: 70,
        supplyUnitCostRate: 10,
        addOns: [
          {
            lineId: "7d92298f1d9e4d58a67c760e37b4e06d",
            description: "CPT STD ADH qqd weefberiuberiubwruhbwrubffuhbruhbrurhbfubg",
            unit: "tubes",
            qtyRule: "Coverage (per Pail/Bag/Roll)",
            qty: 1,
            unitCostRate: 25,
            isTariff: false,
            comment: ""
          },
          {
            lineId: "96f2c957be8f49028c2c8eb4b7dedf69",
            description: "CPT STD INSTALL",
            unit: "SY",
            qtyRule: "Takeoff Qty",
            qty: 100,
            unitCostRate: 4.5,
            isTariff: false,
            comment: ""
          },
          {
            lineId: "28d98cb657534650b0ea006a05b46a78",
            description: "CPT STD FREIGHT",
            unit: "SY",
            qtyRule: "Order Qty",
            qty: 140,
            unitCostRate: 1.5,
            isTariff: false,
            comment: ""
          },
          {
            lineId: "f55f766cde6d446ea9b332460deece2b",
            description: "ind",
            unit: "ea",
            qtyRule: "Tariffs",
            qty: 1,
            unitCostRate: 150,
            isTariff: true,
            ruleValue: 10,
            comment: ""
          }
        ]
      },
      {
        id: "CPT2",
        tag: "CPT2",
        description: "Custom Material 2",
        unit: "SF",
        takeoffQty: 500,
        wasteRatio: 0.15,
        netArea: 250,
        moqBoxMultiple: 5.67,
        supplyUnitCostRate: 20,
        addOns: []
      }
    ]
  }
];