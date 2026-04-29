(function () {
  const React = window.React;
  const ReactDOM = window.ReactDOM;
  const { useMemo, useState } = React;
  const createElement = React.createElement;
  const numberFormatter = new Intl.NumberFormat("en-US");
  const VALID_ORDER_TYPES = ["SI", "S6", "S7", "C8"];
  const VALID_ORDER_TYPE_SET = new Set(VALID_ORDER_TYPES);
  const PDF_WORKER_SRC = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const OCR_WORKER_SRC = "https://cdn.jsdelivr.net/npm/tesseract.js@v5.0.0/dist/worker.min.js";
  const OCR_LANG_PATH = "https://tessdata.projectnaptha.com/4.0.0";
  const OCR_CORE_PATH = "https://cdn.jsdelivr.net/npm/tesseract.js-core@v5.0.0";
  const OCR_RENDER_SCALE = 2;
  const LOW_OCR_CONFIDENCE_THRESHOLD = 70;
  const MIN_PDF_TEXT_CHARACTERS = 80;
  const MIN_PDF_TEXT_LINES = 3;
  const PDF_IGNORED_LINE_PATTERN =
    /(ship from|ship to|carrier|tracking|barcode|page\s+\d+|page \d+ of \d+|totals?\b|description\b|cartons?\b|qty\b|quantity\b|order number\b|item number\b|uom\b)/i;
  const PRODUCT_HINT_PATTERN =
    /\b(?:\d{1,2}X\d{1,2}|tile|porcelain|ceramic|mosaic|beige|white|ivory|gray|grey|graphite|mint|matte|gloss|polished|rectified|board|gout|grout|thinset|trim|membrane|slab|wall|floor|oxford|vidaro|hydroblok|tec|story|schluter)\b/i;
  const UOM_ALIASES = {
    CT: ["CT", "CTN", "CTNS", "CARTON", "CARTONS"],
    PC: ["PC", "PCS", "PIECE", "PIECES"],
    EA: ["EA", "EACH"],
    SF: ["SF", "SQFT", "SQ FT", "S/F", "SQUARE FOOT", "SQUARE FEET"]
  };
  const UOM_LOOKUP = Object.fromEntries(
    Object.entries(UOM_ALIASES).flatMap(([canonicalValue, aliases]) =>
      aliases.map((alias) => [alias, canonicalValue])
    )
  );
  const UOM_REGEX_SOURCE =
    "CARTONS?|CTNS?|CTN|CT|PIECES?|PCS?|PC|EA|EACH|SF|SQFT|SQ\\.?\\s*FT|S\\/F|SQUARE\\s+(?:FOOT|FEET)";
  const QUANTITY_VALUE_REGEX_SOURCE = "\\d[\\d,]*(?:\\.\\d+)?";

  const SEARCH_MODES = [
    {
      id: "product",
      label: "Product",
      placeholder: "Search product description"
    },
    {
      id: "order",
      label: "Order",
      placeholder: "Search order number"
    },
    {
      id: "pallet",
      label: "Pallet",
      placeholder: "Search pallet number"
    }
  ];

  const SAMPLE_DATA_CSV = [
    "ship_date,pallet_number,order_number,order_type,product_description,quantity,uom",
    "2026-04-22,14,18221618,SI,OXFORD BEIGE SW 12X24,320,SF",
    "2026-04-22,14,18221618,SI,TEC GROUT,84,PC",
    "2026-04-22,15,18221631,S6,VIDARO MINT GL 2X10,112.5,SF",
    "2026-04-22,15,18221631,S6,HYDROBLOK BOARD,64,PC",
    "2026-04-22,16,18221645,S7,OXFORD BEIGE SW 12X24,256,SF",
    "2026-04-22,16,18221645,S7,TEC THINSET,9,CT",
    "2026-04-22,17,18221652,C8,VIDARO MINT GL 2X10,97.5,SF",
    "2026-04-22,17,18221652,C8,HYDROBLOK BOARD,48,PC",
    "2026-04-22,18,18221702,SI,STORY WHITE MATTE 3X12,189,SF",
    "2026-04-22,18,18221702,SI,TEC GROUT,72,PC",
    "2026-04-22,19,18221718,S7,OXFORD GRAPHITE SW 12X24,304,SF",
    "2026-04-22,19,18221718,S7,SCHLUTER TRIM,36,PC"
  ].join("\n");

  const COLUMN_ALIASES = {
    ship_date: ["ship_date", "ship date", "shipdate"],
    pallet_number: ["pallet_number", "pallet number", "pallet"],
    pallet_lp: ["pallet_lp", "pallet lp", "lp", "lpn", "pallet_lpn"],
    source_page: ["source_page", "source page", "page", "page_number", "page number"],
    order_number: ["order_number", "order number", "order"],
    order_type: ["order_type", "order type", "type"],
    item_number: ["item_number", "item number", "item", "sku", "product code"],
    product_description: ["product_description", "product description", "description", "product"],
    quantity: ["quantity", "qty"],
    uom: ["uom", "unit", "unit of measurement", "unit_of_measurement", "cartons", "carton"],
    cartons_qty: ["cartons_qty", "cartons qty", "ct_qty", "ct qty", "carton_qty", "carton qty"],
    pieces_qty: ["pieces_qty", "pieces qty", "pcs_qty", "pcs qty", "pc_qty", "pc qty", "ea_qty", "ea qty"],
    square_feet_qty: ["square_feet_qty", "square feet qty", "square_foot_qty", "sqft_qty", "sq ft qty", "sf_qty", "sf qty"],
    other_qty: ["other_qty", "other qty"]
  };

  function h(type, props) {
    const children = Array.prototype.slice.call(arguments, 2).flat();
    return createElement(type, props, ...children);
  }

  function safeText(value) {
    return String(value ?? "").trim();
  }

  function safeUpper(value) {
    return safeText(value).toUpperCase();
  }

  function safeLower(value) {
    return safeText(value).toLowerCase();
  }

  function safeIncludes(value, searchValue) {
    return safeText(value).includes(safeText(searchValue));
  }

  function normalizeText(value) {
    return safeLower(value).replace(/\s+/g, " ").trim();
  }

  function normalizeHeader(value) {
    return normalizeText(value).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  }

  function digitsOnly(value) {
    return String(value ?? "").replace(/\D/g, "");
  }

  function buildPagePalletNumber(pageNumber) {
    const normalizedPageNumber = Number(pageNumber);
    return normalizedPageNumber > 0 ? `P${normalizedPageNumber}` : "P?";
  }

  function parseCsv(text) {
    const rows = [];
    let currentRow = [];
    let currentValue = "";
    let inQuotes = false;

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];

      if (inQuotes) {
        if (character === "\"") {
          if (text[index + 1] === "\"") {
            currentValue += "\"";
            index += 1;
          } else {
            inQuotes = false;
          }
        } else {
          currentValue += character;
        }
        continue;
      }

      if (character === "\"") {
        inQuotes = true;
        continue;
      }

      if (character === ",") {
        currentRow.push(currentValue);
        currentValue = "";
        continue;
      }

      if (character === "\n") {
        currentRow.push(currentValue);
        rows.push(currentRow);
        currentRow = [];
        currentValue = "";
        continue;
      }

      if (character !== "\r") {
        currentValue += character;
      }
    }

    currentRow.push(currentValue);
    if (currentRow.length > 1 || normalizeText(currentRow[0])) {
      rows.push(currentRow);
    }

    return rows;
  }

  function getHeaderIndex(headers, aliases) {
    for (let index = 0; index < headers.length; index += 1) {
      if (aliases.includes(headers[index])) {
        return index;
      }
    }
    return -1;
  }

  function parseCount(value) {
    const cleaned = safeText(value).replace(/,/g, "");
    if (!cleaned) {
      return 0;
    }

    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function parseOrder(orderNumberValue, orderTypeValue) {
    const rawNumber = safeText(orderNumberValue);
    const rawType = safeUpper(orderTypeValue);
    const combinedMatch = rawNumber.match(/(\d{8})\s*([A-Za-z0-9]{2})?/);
    const orderNumber = combinedMatch ? combinedMatch[1] : digitsOnly(rawNumber).slice(0, 8);
    const orderType = rawType || (combinedMatch && combinedMatch[2] ? safeUpper(combinedMatch[2]) : "");
    const display = [orderNumber, orderType].filter(Boolean).join(" ");

    return {
      number: orderNumber || rawNumber,
      type: orderType,
      display: display || rawNumber
    };
  }

  function extractPalletNumber(value) {
    const raw = safeText(value);
    const detectedActualPallet = extractPalletIdentifiersFromText(raw)[0];
    const directShortPalletMatch = raw.match(/^\d{1,2}$/);
    const palletMatch =
      directShortPalletMatch ||
      raw.match(/pallet\s*lp\s*#?\s*([A-Za-z0-9-]+)/i) ||
      raw.match(/#\s*([A-Za-z0-9-]+)/);

    if (detectedActualPallet) {
      return safeUpper(detectedActualPallet);
    }

    if (palletMatch) {
      return safeUpper(palletMatch[1]);
    }

    return safeUpper(raw);
  }

  function formatPalletLabel(palletNumber) {
    if (!palletNumber) {
      return "Pallet";
    }

    if (/^P\d+$/i.test(String(palletNumber))) {
      return String(palletNumber).toUpperCase();
    }

    return /^page\s+\d+/i.test(String(palletNumber)) ? String(palletNumber) : `Pallet # ${palletNumber}`;
  }

  function compareShipDates(left, right) {
    const leftTime = Date.parse(left);
    const rightTime = Date.parse(right);

    if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) {
      return rightTime - leftTime;
    }

    return String(right || "").localeCompare(String(left || ""));
  }

  function comparePalletNumbers(left, right) {
    const leftPageMatch = safeText(left).match(/^P(\d+)$/i);
    const rightPageMatch = safeText(right).match(/^P(\d+)$/i);
    if (leftPageMatch && rightPageMatch) {
      return Number(leftPageMatch[1]) - Number(rightPageMatch[1]);
    }

    const leftNumber = Number(left);
    const rightNumber = Number(right);

    if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
      return leftNumber - rightNumber;
    }

    return String(left || "").localeCompare(String(right || ""));
  }

  function createRowId(prefix) {
    return `${prefix || "row"}-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
  }

  function normalizeOrderType(value) {
    const normalizedValue = safeUpper(value);
    return VALID_ORDER_TYPE_SET.has(normalizedValue) ? normalizedValue : normalizedValue;
  }

  function isNumericText(value) {
    const cleaned = safeText(value).replace(/,/g, "");
    return cleaned !== "" && Number.isFinite(Number(cleaned));
  }

  function hasQuantityValue(value) {
    return isNumericText(value);
  }

  function isPopulatedQuantity(value) {
    if (typeof value === "number") {
      return Number.isFinite(value) && value > 0;
    }

    return hasQuantityValue(value);
  }

  function serializeCount(value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
      return "";
    }

    return Number.isInteger(numericValue) ? String(numericValue) : String(numericValue).replace(/\.0+$/, "");
  }

  function normalizeUom(value) {
    const normalizedValue = safeUpper(value).replace(/\./g, "");
    return normalizedValue ? UOM_LOOKUP[normalizedValue] || normalizedValue : "";
  }

  function normalizeUomDetectionText(text) {
    return String(text || "")
      .replace(/square\s+(?:foot|feet)/gi, "SQFT")
      .replace(/sq\.?\s*ft/gi, "SQFT")
      .replace(/s\/f/gi, "SF");
  }

  function deriveUomValue(rawUomValue, legacyCartonsValue) {
    const normalizedUom = normalizeUom(rawUomValue);
    if (normalizedUom) {
      return normalizedUom;
    }

    if (isNumericText(legacyCartonsValue)) {
      return "CT";
    }

    return normalizeUom(legacyCartonsValue);
  }

  function getUomPriority(uom) {
    switch (normalizeUom(uom)) {
      case "SF":
        return 0;
      case "PC":
        return 1;
      case "CT":
        return 2;
      case "EA":
        return 3;
      default:
        return 9;
    }
  }

  function detectUomFromText(text) {
    const normalizedText = normalizeUomDetectionText(text);
    const uomMatches = uniqueValues(
      (normalizedText.match(new RegExp(`\\b(?:${UOM_REGEX_SOURCE})\\b`, "gi")) || []).map((match) => normalizeUom(match))
    ).filter(Boolean);

    return uomMatches.sort((left, right) => getUomPriority(left) - getUomPriority(right))[0] || "";
  }

  function formatQuantityWithUom(quantity, uom) {
    const formattedQuantity = formatNumber(quantity);
    return uom ? `${formattedQuantity} ${uom}` : formattedQuantity;
  }

  function mapQuantityToBuckets(quantity, uom) {
    const normalizedUom = normalizeUom(uom);
    const quantityValue = String(quantity || "").trim();
    const quantityBuckets = {
      cartonsQty: "",
      piecesQty: "",
      squareFeetQty: "",
      otherQty: ""
    };

    if (!quantityValue) {
      return quantityBuckets;
    }

    if (normalizedUom === "CT") {
      quantityBuckets.cartonsQty = quantityValue;
    } else if (normalizedUom === "PC" || normalizedUom === "EA") {
      quantityBuckets.piecesQty = quantityValue;
    } else if (normalizedUom === "SF") {
      quantityBuckets.squareFeetQty = quantityValue;
    } else {
      quantityBuckets.otherQty = quantityValue;
    }

    return quantityBuckets;
  }

  function readQuantityBuckets(input, options) {
    const config = options || {};
    const preferNumbers = Boolean(config.preferNumbers);
    const explicitBuckets = {
      cartonsQty: input.cartonsQty ?? input.cartons_qty ?? "",
      piecesQty: input.piecesQty ?? input.pieces_qty ?? "",
      squareFeetQty: input.squareFeetQty ?? input.square_feet_qty ?? input.squareFootQty ?? "",
      otherQty: input.otherQty ?? input.other_qty ?? ""
    };
    const hasExplicitBuckets = Object.values(explicitBuckets).some((value) => normalizeText(value));
    const fallbackBuckets = hasExplicitBuckets
      ? explicitBuckets
      : mapQuantityToBuckets(input.quantity, deriveUomValue(input.uom, input.cartons));

    return Object.fromEntries(
      Object.entries(fallbackBuckets).map(([fieldName, value]) => [
        fieldName,
        preferNumbers ? parseCount(value) : String(value || "").trim()
      ])
    );
  }

  function getPrimaryQuantityPair(quantityBuckets) {
    const orderedPairs = [
      { quantity: quantityBuckets.cartonsQty, uom: "CT" },
      { quantity: quantityBuckets.piecesQty, uom: "PC" },
      { quantity: quantityBuckets.squareFeetQty, uom: "SF" },
      { quantity: quantityBuckets.otherQty, uom: "OTHER" }
    ];

    return orderedPairs.find((entry) => isPopulatedQuantity(entry.quantity)) || {
      quantity: 0,
      uom: ""
    };
  }

  function getQuantityDisplayParts(quantityBuckets) {
    const orderedPairs = [
      { quantity: quantityBuckets.cartonsQty, uom: "CT" },
      { quantity: quantityBuckets.piecesQty, uom: "PC" },
      { quantity: quantityBuckets.squareFeetQty, uom: "SF" },
      { quantity: quantityBuckets.otherQty, uom: "OTHER" }
    ];

    return orderedPairs
      .filter((entry) => isPopulatedQuantity(entry.quantity))
      .map((entry) => formatQuantityWithUom(entry.quantity, entry.uom));
  }

  function buildDisplayQty(quantityBuckets) {
    const displayParts = getQuantityDisplayParts(quantityBuckets);
    return displayParts.length > 0 ? displayParts.join(" + ") : "";
  }

  function buildQuantityTotals(rows) {
    const totals = new Map();

    rows.forEach((row) => {
      [
        ["CT", row.cartonsQty],
        ["PC", row.piecesQty],
        ["SF", row.squareFeetQty],
        ["OTHER", row.otherQty]
      ].forEach(([uom, value]) => {
        const numericValue = parseCount(value);
        if (!isPopulatedQuantity(value)) {
          return;
        }

        totals.set(uom, (totals.get(uom) || 0) + numericValue);
      });
    });

    return Array.from(totals.entries()).map(([uom, total]) => ({
      uom: uom === "UNITS" ? "" : uom,
      total
    }));
  }

  function formatQuantityTotals(totals) {
    const orderedUoms = ["CT", "PC", "SF", "OTHER"];
    return (totals || [])
      .slice()
      .sort((left, right) => orderedUoms.indexOf(left.uom) - orderedUoms.indexOf(right.uom))
      .map((entry) => formatQuantityWithUom(entry.total, entry.uom))
      .join(", ");
  }

  function createAppRow(input, rowIndex) {
    const rawShipDate = safeText(input.shipDate) || "Imported PDF";
    const rawPallet = safeText(input.palletNumber || input.palletId);
    const rawPalletLp = safeText(input.palletLp || input.pallet_lp);
    const rawOrderNumber = safeText(input.orderNumber);
    const rawOrderType = normalizeOrderType(input.orderType || "");
    const rawProduct = safeText(input.productDescription);
    const rawItemNumber = safeText(input.itemNumber);
    const sourcePage = Number(input.sourcePage || input.source_page || input.pageNumber || 0);
    const parsedOrder = parseOrder(rawOrderNumber, rawOrderType);
    const palletNumber = extractPalletNumber(rawPallet || (sourcePage ? buildPagePalletNumber(sourcePage) : "UNASSIGNED"));
    const quantityBuckets = readQuantityBuckets(input, { preferNumbers: true });
    const primaryQuantityPair = getPrimaryQuantityPair(quantityBuckets);
    const displayQty = buildDisplayQty(quantityBuckets);

    return {
      id: `${rawShipDate}-${palletNumber}-${parsedOrder.display}-${rawItemNumber}-${rowIndex}`,
      shipDate: rawShipDate,
      sourcePage,
      palletNumber,
      palletLabel: formatPalletLabel(palletNumber),
      palletLp: rawPalletLp,
      orderNumber: parsedOrder.number,
      orderType: parsedOrder.type,
      orderDisplay: parsedOrder.display,
      itemNumber: rawItemNumber,
      productDescription: rawProduct,
      quantity: parseCount(primaryQuantityPair.quantity),
      uom: primaryQuantityPair.uom === "OTHER" ? "" : primaryQuantityPair.uom,
      cartonsQty: quantityBuckets.cartonsQty,
      piecesQty: quantityBuckets.piecesQty,
      squareFeetQty: quantityBuckets.squareFeetQty,
      otherQty: quantityBuckets.otherQty,
      displayQty,
      searchIndex: {
        product: normalizeText(rawProduct),
        orderText: normalizeText(`${rawOrderNumber} ${parsedOrder.display} ${parsedOrder.type}`),
        orderDigits: digitsOnly(`${rawOrderNumber}${parsedOrder.number}`),
        palletText: normalizeText(`${rawPallet} ${rawPalletLp} ${palletNumber} ${formatPalletLabel(palletNumber)} page ${sourcePage}`),
        quantityText: normalizeText(displayQty)
      }
    };
  }

  function createPreviewRow(input, rowIndex) {
    const rawOcrConfidence = Number(input.ocrConfidence);
    const quantityBuckets = readQuantityBuckets(input);
    const primaryQuantityPair = getPrimaryQuantityPair(quantityBuckets);
    const displayQty = buildDisplayQty(quantityBuckets);
    const sourcePage = Number(input.sourcePage || input.source_page || input.pageNumber || 0);
    const normalizedPalletNumber = safeText(input.palletNumber || input.palletId) || (sourcePage ? buildPagePalletNumber(sourcePage) : "");
    const previewRow = {
      id: input.id || createRowId(`preview-${rowIndex}`),
      sourcePage,
      pageNumber: Number(input.pageNumber || 0),
      pageLabel: safeText(input.pageLabel || (input.pageNumber ? `Page ${input.pageNumber}` : "")),
      blockId: safeText(input.blockId),
      palletNumber: normalizedPalletNumber,
      palletLp: safeText(input.palletLp || input.pallet_lp),
      orderNumber: digitsOnly(input.orderNumber).slice(0, 8),
      orderType: normalizeOrderType(input.orderType || ""),
      itemNumber: safeText(input.itemNumber),
      productDescription: safeText(input.productDescription) || "Needs review",
      quantity: safeText(primaryQuantityPair.quantity || input.quantity),
      uom: primaryQuantityPair.uom === "OTHER" ? "" : primaryQuantityPair.uom,
      cartonsQty: quantityBuckets.cartonsQty,
      piecesQty: quantityBuckets.piecesQty,
      squareFeetQty: quantityBuckets.squareFeetQty,
      otherQty: quantityBuckets.otherQty,
      displayQty,
      confidence: safeLower(input.confidence || "low") === "high" ? "high" : "low",
      confidenceReason: safeText(input.confidenceReason),
      extractionMethod: safeText(input.extractionMethod || "text PDF") || "text PDF",
      ocrConfidence: Number.isFinite(rawOcrConfidence) ? Math.round(rawOcrConfidence) : null
    };

    return applyPreviewReviewState(previewRow);
  }

  function getPreviewRowReviewIssues(row) {
    const reviewIssues = [];
    const quantityBuckets = readQuantityBuckets(row);

    if (!safeText(row.palletNumber)) {
      reviewIssues.push("missing pallet number");
    }

    if (!/^\d{8}$/.test(digitsOnly(row.orderNumber))) {
      reviewIssues.push("order number needs review");
    }

    if (!VALID_ORDER_TYPE_SET.has(normalizeOrderType(row.orderType))) {
      reviewIssues.push("missing order type");
    }

    if (!safeText(row.productDescription) || safeText(row.productDescription) === "Needs review") {
      reviewIssues.push("description needs review");
    }

    if (!Object.values(quantityBuckets).some((value) => isPopulatedQuantity(value))) {
      reviewIssues.push("missing qty");
    }

    return reviewIssues;
  }

  function applyPreviewReviewState(row) {
    const reviewIssues = getPreviewRowReviewIssues(row);
    const normalizedConfidence = safeLower(row.confidence || "low") === "high" ? "high" : "low";
    const existingReason = safeText(row.confidenceReason);
    const baseReason = existingReason.replace(/\s*Needs review:.*$/i, "").trim();

    if (reviewIssues.length === 0) {
      return {
        ...row,
        confidence: normalizedConfidence,
        confidenceReason: baseReason
      };
    }

    const reviewReason = `Needs review: ${reviewIssues.join(", ")}.`;
    return {
      ...row,
      confidence: "low",
      confidenceReason: baseReason ? `${baseReason} ${reviewReason}` : reviewReason
    };
  }

  function countRowsNeedingReview(rows) {
    return (rows || []).filter((row) => applyPreviewReviewState(row).confidence === "low").length;
  }

  function createBlankPreviewRow(defaultPalletNumber, pageNumber) {
    return createPreviewRow(
      {
        sourcePage: pageNumber || 0,
        pageNumber: pageNumber || 0,
        pageLabel: defaultPalletNumber ? formatPalletLabel(defaultPalletNumber) : pageNumber ? buildPagePalletNumber(pageNumber) : "",
        palletNumber: defaultPalletNumber || "",
        palletLp: "",
        orderNumber: "",
        orderType: "",
        itemNumber: "",
        productDescription: "",
        cartonsQty: "",
        piecesQty: "",
        squareFeetQty: "",
        otherQty: "",
        confidence: "low",
        confidenceReason: "Manual row added.",
        extractionMethod: "manual",
        ocrConfidence: null
      },
      0
    );
  }

  function validatePreviewRows(previewRows, shipDate) {
    const activeRows = previewRows.filter((row) =>
      [
        row.palletNumber,
        row.orderNumber,
        row.orderType,
        row.itemNumber,
        row.productDescription,
        row.cartonsQty,
        row.piecesQty,
        row.squareFeetQty,
        row.otherQty
      ]
        .some((value) => normalizeText(value))
    );

    if (activeRows.length === 0) {
      throw new Error("Add at least one parsed row before saving.");
    }
    const normalizedRows = activeRows.map((row, rowIndex) => {
      const quantityBuckets = readQuantityBuckets(row);
      const normalizedRow = applyPreviewReviewState(
        createPreviewRow(
          {
            id: row.id,
            sourcePage: row.sourcePage,
            pageNumber: row.pageNumber,
            pageLabel: row.pageLabel,
            blockId: row.blockId,
            palletNumber: safeText(row.palletNumber),
            palletLp: safeText(row.palletLp || row.pallet_lp),
            orderNumber: safeText(row.orderNumber),
            orderType: safeUpper(row.orderType),
            itemNumber: safeText(row.itemNumber),
            productDescription: safeText(row.productDescription) || "Needs review",
            cartonsQty: Number(row.cartonsQty || 0),
            piecesQty: Number(row.piecesQty || 0),
            squareFeetQty: Number(row.squareFeetQty || 0),
            otherQty: Number(row.otherQty || 0),
            confidence: row.confidence,
            confidenceReason: row.confidenceReason,
            extractionMethod: row.extractionMethod,
            ocrConfidence: row.ocrConfidence
          },
          rowIndex
        )
      );

      return {
        previewRow: normalizedRow,
        appRow: createAppRow(
          {
            shipDate: safeText(shipDate) || "Imported PDF",
            sourcePage: normalizedRow.sourcePage,
            palletNumber: normalizedRow.palletNumber,
            palletLp: normalizedRow.palletLp,
            orderNumber: digitsOnly(normalizedRow.orderNumber).slice(0, 8),
            orderType: VALID_ORDER_TYPE_SET.has(normalizeOrderType(normalizedRow.orderType))
              ? normalizeOrderType(normalizedRow.orderType)
              : "",
            itemNumber: normalizedRow.itemNumber,
            productDescription: normalizedRow.productDescription || "Needs review",
            cartonsQty: serializeCount(quantityBuckets.cartonsQty),
            piecesQty: serializeCount(quantityBuckets.piecesQty),
            squareFeetQty: serializeCount(quantityBuckets.squareFeetQty),
            otherQty: serializeCount(quantityBuckets.otherQty)
          },
          rowIndex
        )
      };
    });

    return {
      rows: normalizedRows.map((entry) => entry.appRow),
      normalizedPreviewRows: normalizedRows.map((entry) => entry.previewRow),
      reviewCount: normalizedRows.filter((entry) => entry.previewRow.confidence === "low").length
    };
  }

  function joinPdfLineText(items) {
    let joinedText = "";

    items.forEach((item, index) => {
      if (index === 0) {
        joinedText = item.text;
        return;
      }

      const previousItem = items[index - 1];
      const gap = item.x - (previousItem.x + previousItem.width);
      const shouldAddSpace = gap > 2 || /[A-Za-z0-9)]$/.test(previousItem.text);
      joinedText += `${shouldAddSpace ? " " : ""}${item.text}`;
    });

    return joinedText.replace(/\s+/g, " ").trim();
  }

  function groupPdfItemsIntoLines(items) {
    const tokens = items
      .map((item) => {
        const text = String(item.str || "").replace(/\u00a0/g, " ").trim();
        if (!text) {
          return null;
        }

        const height = Math.abs(item.height || item.transform[3] || 0);
        return {
          text,
          x: item.transform[4],
          y: item.transform[5],
          width: item.width || 0,
          height
        };
      })
      .filter(Boolean)
      .sort((left, right) => {
        const verticalDifference = Math.abs(right.y - left.y);
        if (verticalDifference > 3) {
          return right.y - left.y;
        }
        return left.x - right.x;
      });

    const lines = [];

    tokens.forEach((token) => {
      const tolerance = Math.max(2.5, token.height * 0.45);
      const matchingLine = lines.find((line) => Math.abs(line.y - token.y) <= tolerance);

      if (!matchingLine) {
        lines.push({
          y: token.y,
          items: [token]
        });
        return;
      }

      matchingLine.items.push(token);
    });

    return lines
      .map((line) => {
        const sortedItems = line.items.sort((left, right) => left.x - right.x);
        return {
          y: line.y,
          items: sortedItems,
          text: joinPdfLineText(sortedItems)
        };
      })
      .sort((left, right) => right.y - left.y);
  }

  function extractShipmentDateFromText(text) {
    const normalizedText = String(text || "");
    const matches = [
      normalizedText.match(/\b(\d{4}-\d{2}-\d{2})\b/),
      normalizedText.match(/\b(\d{1,2}\/\d{1,2}\/\d{2,4})\b/),
      normalizedText.match(/\b(\d{1,2}-\d{1,2}-\d{2,4})\b/)
    ].filter(Boolean);

    return matches.length > 0 ? matches[0][1] : "";
  }

  function uniqueValues(values) {
    return Array.from(
      new Set(
        (values || [])
          .map((value) => safeText(value))
          .filter(Boolean)
      )
    );
  }

  function escapeRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function extractPalletIdentifiersFromText(text) {
    const normalizedText = String(text || "");
    const palletIdentifiers = [];
    const lines = normalizedText
      .replace(/\u00a0/g, " ")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const palletPatterns = [
      /\bthis\s+is\s+pallet\b[^0-9]{0,12}(\d{1,2})\b/gi,
      /\bpallet\b(?!\s*(?:lp|lpn)\b)\s*(?:number|no\.?|#)?\s*[:#-]\s*(\d{1,2})\b/gi,
      /\bpallet\b(?!\s*(?:lp|lpn)\b)\s+(?:number|no\.?\s*)?(\d{1,2})\b/gi
    ];

    lines.forEach((line) => {
      if (!/\bpallet\b/i.test(line) || /\bpallet\s*(?:lp|lpn)\b/i.test(line)) {
        return;
      }

      if (/\bpallet\b.*\bof\b/i.test(line) && !/\bthis\s+is\s+pallet\b/i.test(line)) {
        return;
      }

      palletPatterns.forEach((pattern) => {
        pattern.lastIndex = 0;
        let match = pattern.exec(line);
        while (match) {
          const candidate = safeUpper(match[1]);
          if (candidate && !VALID_ORDER_TYPE_SET.has(candidate)) {
            palletIdentifiers.push(candidate);
          }
          match = pattern.exec(line);
        }
      });
    });

    if (palletIdentifiers.length === 0) {
      const fallbackMatch = normalizedText.match(/\bthis\s+is\s+pallet\b[^0-9]{0,12}(\d{1,2})\b/i);
      if (fallbackMatch && fallbackMatch[1]) {
        palletIdentifiers.push(safeUpper(fallbackMatch[1]));
      }
    }

    return uniqueValues(palletIdentifiers);
  }

  function extractPalletFromText(text) {
    return extractPalletIdentifiersFromText(text)[0] || "";
  }

  function extractPalletLpFromText(text) {
    const normalizedText = safeText(text);
    const palletLpPatterns = [
      /pallet\s*lp\s*#?\s*([A-Z0-9-]{3,})/i,
      /\blpn(?:\s*(?:id|number))?\s*(?:#|:)?\s*([A-Z0-9-]{3,})/i,
      /\blp\s*(?:#|:)?\s*([A-Z0-9-]{3,})/i
    ];

    for (const pattern of palletLpPatterns) {
      const match = normalizedText.match(pattern);
      if (match && match[1]) {
        return safeUpper(match[1]);
      }
    }

    return "";
  }

  function looksLikeItemNumber(token) {
    const normalizedToken = String(token || "").trim();
    return normalizedToken.length >= 5 && /\d/.test(normalizedToken);
  }

  function cleanupLooseProductText(text) {
    let cleanedText = String(text || "");
    cleanedText = cleanedText.replace(/\b\d{8}\b/g, " ");
    cleanedText = cleanedText.replace(/\b(?:SI|S6|S7|C8)\b/gi, " ");
    cleanedText = cleanedText.replace(/pallet(?:\s*(?:id|number|lp|lpn))?\s*(?:#|:)?\s*[A-Z0-9-]+/gi, " ");
    cleanedText = cleanedText.replace(/\blp(?:n)?\s*(?:#|:)?\s*[A-Z0-9-]+/gi, " ");
    cleanedText = cleanedText.replace(/\bsquare\s+(?:foot|feet)\b/gi, " ");
    cleanedText = cleanedText.replace(/\bsq\.?\s*ft\b/gi, " ");
    cleanedText = cleanedText.replace(/\b(?:qty|pick qty|uom|cartons?|ctns?|ctn|ct|pieces?|pcs?|pc|ea|each|sf|sqft|s\/f|item|sku|tracking|carrier|ship from|ship to|total|page)\b/gi, " ");
    return cleanedText.replace(/\s+/g, " ").trim();
  }

  function looksLikeProductDescriptionText(text) {
    const normalizedLine = cleanupLooseProductText(text);
    if (!normalizedLine || PDF_IGNORED_LINE_PATTERN.test(normalizedLine)) {
      return false;
    }

    if (/\b(?:tracking|carrier|ship from|ship to|total|page)\b/i.test(normalizedLine)) {
      return false;
    }

    const letterMatches = normalizedLine.match(/[A-Za-z]/g) || [];
    if (letterMatches.length < 4) {
      return false;
    }

    const uppercaseMatches = normalizedLine.match(/[A-Z]/g) || [];
    const uppercaseRatio = letterMatches.length > 0 ? uppercaseMatches.length / letterMatches.length : 0;
    return PRODUCT_HINT_PATTERN.test(normalizedLine) || uppercaseRatio >= 0.5;
  }

  function detectCandidateProductDescriptions(lines) {
    return uniqueValues(
      lines
        .map((line) => cleanupLooseProductText(line.text))
        .filter((text) => looksLikeProductDescriptionText(text))
    ).slice(0, 10);
  }

  function dedupePreviewRows(rows) {
    const seenKeys = new Set();

    return rows.filter((row) => {
      const key = [
        normalizeText(row.palletNumber),
        digitsOnly(row.orderNumber),
        normalizeOrderType(row.orderType),
        normalizeText(row.itemNumber),
        normalizeText(row.productDescription),
        normalizeText(row.cartonsQty),
        normalizeText(row.piecesQty),
        normalizeText(row.squareFeetQty),
        normalizeText(row.otherQty)
      ].join("|");

      if (!key.replace(/\|/g, "")) {
        return false;
      }

      if (seenKeys.has(key)) {
        return false;
      }

      seenKeys.add(key);
      return true;
    });
  }

  function findNearbyOrderType(lines, lineIndex) {
    const textWindow = lines
      .slice(Math.max(0, lineIndex - 1), Math.min(lines.length, lineIndex + 3))
      .map((line) => line.text)
      .join(" ");
    const typeMatch = textWindow.match(/\b(SI|S6|S7|C8)\b/i);
    return typeMatch ? normalizeOrderType(typeMatch[1]) : "";
  }

  function extractNearestPallet(lines, lineIndex, pageDefaultPallet) {
    for (let offset = 0; offset <= 5; offset += 1) {
      const previousLine = lines[lineIndex - offset];
      if (!previousLine) {
        continue;
      }

      const detectedPallet = extractPalletIdentifiersFromText(previousLine.text)[0];
      if (detectedPallet) {
        return detectedPallet;
      }
    }

    for (let offset = 1; offset <= 2; offset += 1) {
      const nextLine = lines[lineIndex + offset];
      if (!nextLine) {
        continue;
      }

      const detectedPallet = extractPalletIdentifiersFromText(nextLine.text)[0];
      if (detectedPallet) {
        return detectedPallet;
      }
    }

    const nearbyText = lines
      .slice(Math.max(0, lineIndex - 3), Math.min(lines.length, lineIndex + 3))
      .map((line) => line.text)
      .join("\n");

    return extractPalletIdentifiersFromText(nearbyText)[0] || pageDefaultPallet;
  }

  function extractItemNumberFromContext(anchorText, windowText, orderType) {
    const labeledMatch = windowText.match(/\b(?:item|sku|item\s*#|item number|product code)\s*[:#]?\s*([A-Z0-9./_-]{5,})\b/i);
    if (labeledMatch) {
      return labeledMatch[1];
    }

    const tokens = `${anchorText} ${windowText}`.replace(/\s+/g, " ").trim().split(/\s+/);
    const typeIndex = tokens.findIndex((token) => normalizeOrderType(token) === orderType);
    if (typeIndex === -1) {
      return "";
    }

    for (let index = typeIndex + 1; index < Math.min(tokens.length, typeIndex + 5); index += 1) {
      const candidate = tokens[index].replace(/[^A-Za-z0-9./_-]/g, "");
      if (looksLikeItemNumber(candidate) && !/^\d{8}$/.test(candidate)) {
        return candidate;
      }
    }

    return "";
  }

  function extractLabeledQuantity(text, labelExpression) {
    const match = String(text || "").match(labelExpression);
    return match ? match[1] : "";
  }

  function stripTokensForNumericSearch(text, orderNumber, orderType, itemNumber) {
    let cleanedText = String(text || "");

    if (orderNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(orderNumber)}\\b`, "g"), " ");
    }

    if (orderType) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(orderType)}\\b`, "gi"), " ");
    }

    if (itemNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(itemNumber)}\\b`, "g"), " ");
    }

    cleanedText = cleanedText.replace(/pallet(?:\s*(?:id|number|lp|lpn))?\s*(?:#|:)?\s*[A-Z0-9-]+/gi, " ");
    cleanedText = cleanedText.replace(/\blp(?:n)?\s*(?:#|:)?\s*[A-Z0-9-]+/gi, " ");
    cleanedText = cleanedText.replace(/\bsquare\s+(?:foot|feet)\b/gi, " ");
    cleanedText = cleanedText.replace(/\bsq\.?\s*ft\b/gi, " ");
    return cleanedText;
  }

  function collectQuantityCandidates(text) {
    const normalizedText = normalizeUomDetectionText(text);
    const quantityCandidates = [];
    const candidatePatterns = [
      {
        regex: new RegExp(
          `\\b(?:pick\\s*qty|qty|quantity)\\s*[:#]?\\s*(${QUANTITY_VALUE_REGEX_SOURCE})\\s*(${UOM_REGEX_SOURCE})\\b`,
          "gi"
        ),
        quantityIndex: 1,
        uomIndex: 2,
        score: 40
      },
      {
        regex: new RegExp(`\\b(${UOM_REGEX_SOURCE})\\s*[:#]?\\s*(${QUANTITY_VALUE_REGEX_SOURCE})\\b`, "gi"),
        quantityIndex: 2,
        uomIndex: 1,
        score: 30
      },
      {
        regex: new RegExp(`\\b(${QUANTITY_VALUE_REGEX_SOURCE})\\s*(${UOM_REGEX_SOURCE})\\b`, "gi"),
        quantityIndex: 1,
        uomIndex: 2,
        score: 25
      }
    ];

    candidatePatterns.forEach((pattern) => {
      pattern.regex.lastIndex = 0;
      let match = pattern.regex.exec(normalizedText);
      while (match) {
        const quantity = String(match[pattern.quantityIndex] || "").trim();
        const uom = normalizeUom(match[pattern.uomIndex] || "");
        if (quantity && uom) {
          quantityCandidates.push({
            quantity,
            uom,
            quantitySource: "labeled",
            uomSource: "labeled",
            score: pattern.score
          });
        }
        match = pattern.regex.exec(normalizedText);
      }
    });

    return quantityCandidates;
  }

  function selectPreferredQuantityCandidate(candidates) {
    if (!candidates || candidates.length === 0) {
      return null;
    }

    return candidates.slice().sort((left, right) => {
      const priorityDifference = getUomPriority(left.uom) - getUomPriority(right.uom);
      if (priorityDifference !== 0) {
        return priorityDifference;
      }

      if (right.score !== left.score) {
        return right.score - left.score;
      }

      return parseCount(right.quantity) - parseCount(left.quantity);
    })[0];
  }

  function pickFallbackQuantity(numericTokens, preferredUom) {
    if (!numericTokens || numericTokens.length === 0) {
      return "";
    }

    if (preferredUom === "SF") {
      return numericTokens
        .slice()
        .sort((left, right) => parseCount(right) - parseCount(left))[0];
    }

    return numericTokens[numericTokens.length - 1];
  }

  function assignQuantityCandidateToBuckets(quantityBuckets, quantity, uom) {
    const normalizedUom = normalizeUom(uom);
    const numericQuantity = parseCount(quantity);
    const nextValue = serializeCount(numericQuantity);

    if (!nextValue && numericQuantity !== 0) {
      return quantityBuckets;
    }

    if (normalizedUom === "CT") {
      quantityBuckets.cartonsQty = serializeCount(parseCount(quantityBuckets.cartonsQty) + numericQuantity);
    } else if (normalizedUom === "PC" || normalizedUom === "EA") {
      quantityBuckets.piecesQty = serializeCount(parseCount(quantityBuckets.piecesQty) + numericQuantity);
    } else if (normalizedUom === "SF") {
      quantityBuckets.squareFeetQty = serializeCount(parseCount(quantityBuckets.squareFeetQty) + numericQuantity);
    } else {
      quantityBuckets.otherQty = serializeCount(parseCount(quantityBuckets.otherQty) + numericQuantity);
    }

    return quantityBuckets;
  }

  function extractQuantityAndUomDetails(text, orderNumber, orderType, itemNumber) {
    const quantityCandidates = collectQuantityCandidates(text);
    const uniqueCandidates = [];
    const seenCandidateKeys = new Set();

    quantityCandidates.forEach((candidate) => {
      const candidateKey = `${candidate.quantity}|${candidate.uom}`;
      if (seenCandidateKeys.has(candidateKey)) {
        return;
      }

      seenCandidateKeys.add(candidateKey);
      uniqueCandidates.push(candidate);
    });

    const preferredCandidate = selectPreferredQuantityCandidate(uniqueCandidates);
    const detectedUom = preferredCandidate ? preferredCandidate.uom : detectUomFromText(text);
    const numericSource = stripTokensForNumericSearch(text, orderNumber, orderType, itemNumber);
    const numericTokens = uniqueValues(
      (numericSource.match(new RegExp(`\\b${QUANTITY_VALUE_REGEX_SOURCE}\\b`, "g")) || []).filter(
        (token) => digitsOnly(token).length < 8
      )
    );
    const fallbackQuantity = pickFallbackQuantity(numericTokens, detectedUom);
    const quantityBuckets = uniqueCandidates.reduce(
      (currentBuckets, candidate) => assignQuantityCandidateToBuckets(currentBuckets, candidate.quantity, candidate.uom),
      {
        cartonsQty: "",
        piecesQty: "",
        squareFeetQty: "",
        otherQty: ""
      }
    );

    if (!buildDisplayQty(quantityBuckets) && fallbackQuantity) {
      assignQuantityCandidateToBuckets(quantityBuckets, fallbackQuantity, detectedUom || "OTHER");
    }

    const displayQty = buildDisplayQty(quantityBuckets);
    const hasAnyQuantity = Boolean(displayQty);

    return {
      quantity: preferredCandidate ? preferredCandidate.quantity : fallbackQuantity,
      uom: detectedUom,
      cartonsQty: quantityBuckets.cartonsQty,
      piecesQty: quantityBuckets.piecesQty,
      squareFeetQty: quantityBuckets.squareFeetQty,
      otherQty: quantityBuckets.otherQty,
      displayQty,
      quantitySource: uniqueCandidates.length > 0 ? "labeled" : fallbackQuantity ? "fallback" : "missing",
      uomSource: uniqueCandidates.length > 0 ? "labeled" : detectedUom ? "detected" : "missing",
      hasAnyQuantity
    };
  }

  function extractQuantityAndUom(anchorText, windowText, orderNumber, orderType, itemNumber) {
    return extractQuantityAndUomDetails(windowText || anchorText, orderNumber, orderType, itemNumber);
  }

  function cleanupRowText(text, context) {
    let cleanedText = cleanupLooseProductText(text);

    if (context.orderNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.orderNumber)}\\b`, "g"), " ");
    }

    if (context.orderType) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.orderType)}\\b`, "gi"), " ");
    }

    if (context.itemNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.itemNumber)}\\b`, "g"), " ");
    }

    [context.quantity, context.cartonsQty, context.piecesQty, context.squareFeetQty, context.otherQty].forEach((value) => {
      if (value) {
        cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(String(value))}\\b`, "g"), " ");
      }
    });

    [context.uom, "CT", "PC", "EA", "SF", "OTHER"].forEach((value) => {
      if (value) {
        cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(String(value))}\\b`, "gi"), " ");
      }
    });

    return cleanedText.replace(/\s+/g, " ").trim();
  }

  function extractDescriptionFromContext(lines, lineIndex, context) {
    const descriptionCandidates = [];

    for (let offset = 0; offset < 3; offset += 1) {
      const currentLine = lines[lineIndex + offset];
      if (!currentLine) {
        break;
      }

      if (offset > 0 && /\b\d{8}\b/.test(currentLine.text)) {
        break;
      }

      if (offset > 0 && extractPalletIdentifiersFromText(currentLine.text).length > 0) {
        break;
      }

      const cleanedText = cleanupRowText(currentLine.text, context);
      if (looksLikeProductDescriptionText(cleanedText)) {
        descriptionCandidates.push(cleanedText);
      }
    }

    const description = uniqueValues(descriptionCandidates).join(" ").trim();
    return description || "Needs review";
  }

  function getMeaningfulTextStats(rawText) {
    const normalizedRawText = String(rawText || "");
    return {
      characterCount: normalizedRawText.replace(/\s+/g, "").length,
      lineCount: normalizedRawText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean).length
    };
  }

  function needsOcrForRawText(rawText) {
    const textStats = getMeaningfulTextStats(rawText);
    return (
      textStats.characterCount > 0 &&
      (
        textStats.characterCount < MIN_PDF_TEXT_CHARACTERS ||
        (textStats.characterCount < MIN_PDF_TEXT_CHARACTERS * 2 &&
          textStats.lineCount < MIN_PDF_TEXT_LINES + 2)
      )
    );
  }

  function buildPageWarning(options) {
    const rawText = String(options.rawText || "");
    const pageRows = options.pageRows || [];
    const extractionMethod = options.extractionMethod || "text PDF";
    const needsOcr = Boolean(options.needsOcr);
    const ocrConfidence = Number.isFinite(options.ocrConfidence) ? Math.round(options.ocrConfidence) : null;
    const weakText = rawText ? needsOcrForRawText(rawText) : false;
    const warnings = [];

    if (extractionMethod === "text PDF" && !rawText) {
      warnings.push("This PDF appears image-based and needs OCR. No raw extracted text was found on this page.");
    } else if (extractionMethod === "text PDF" && needsOcr) {
      warnings.push("This PDF appears image-based and needs OCR.");
    } else if (extractionMethod === "OCR" && !rawText) {
      warnings.push("OCR returned very little text from this page. Review manually.");
    } else if (extractionMethod === "OCR" && weakText) {
      warnings.push("OCR returned very little text from this page. Review manually.");
    } else if (extractionMethod === "OCR" && ocrConfidence !== null && ocrConfidence < LOW_OCR_CONFIDENCE_THRESHOLD) {
      warnings.push(`OCR confidence is low on this page (${ocrConfidence}%).`);
    }

    if (rawText && pageRows.length === 0) {
      warnings.push("No confident rows found on this page. Review the raw text and add or edit rows below.");
    } else if (pageRows.some((row) => row.confidence === "low" || row.productDescription === "Needs review")) {
      warnings.push("Some rows need review.");
    }

    return warnings.join(" ");
  }

  function buildLinesFromRawText(rawText) {
    return String(rawText || "")
      .split(/\r?\n/)
      .map((line, lineIndex) => ({
        text: String(line || "").trim(),
        y: lineIndex
      }))
      .filter((line) => line.text);
  }

  function findOrderTypeInText(text) {
    const match = String(text || "").match(/\b(SI|S6|S7|C8)\b/i);
    return match ? normalizeOrderType(match[1]) : "";
  }

  function findLeadingOrderNumber(text) {
    const normalizedText = String(text || "").trim();
    const orderMatch = normalizedText.match(/\b(\d{8})\b/);

    if (!orderMatch || typeof orderMatch.index !== "number") {
      return null;
    }

    // Real order rows place the 8-digit order near the left edge; later matches are usually continuation noise.
    if (orderMatch.index > 24) {
      return null;
    }

    return {
      orderNumber: orderMatch[1],
      index: orderMatch.index
    };
  }

  function findItemBlockStartMatch(lines, lineIndex) {
    const anchorLine = lines[lineIndex];
    if (!anchorLine) {
      return null;
    }

    const leadingOrder = findLeadingOrderNumber(anchorLine.text);
    if (!leadingOrder) {
      return null;
    }

    const nearbyText = lines
      .slice(lineIndex, Math.min(lines.length, lineIndex + 2))
      .map((line) => line.text)
      .join(" ");
    const orderType = findOrderTypeInText(nearbyText);

    if (!orderType) {
      return null;
    }

    return {
      lineIndex,
      orderNumber: leadingOrder.orderNumber,
      orderType
    };
  }

  function splitPageIntoItemBlocks(lines, pageNumber) {
    const itemBlocks = [];
    let currentBlock = null;

    lines.forEach((line, lineIndex) => {
      const startMatch = findItemBlockStartMatch(lines, lineIndex);
      if (startMatch && currentBlock) {
        itemBlocks.push({
          ...currentBlock,
          endLineIndex: lineIndex - 1,
          rawText: currentBlock.lines.map((entry) => entry.text).join("\n").trim()
        });
      }

      if (startMatch) {
        currentBlock = {
          id: createRowId(`block-${pageNumber}-${itemBlocks.length + 1}`),
          blockNumber: itemBlocks.length + 1,
          pageNumber,
          palletNumber: buildPagePalletNumber(pageNumber),
          palletLp: extractPalletLpFromText(
            lines
              .slice(Math.max(0, lineIndex - 3), Math.min(lines.length, lineIndex + 3))
              .map((line) => line.text)
              .join("\n")
          ),
          startLineIndex: lineIndex,
          endLineIndex: lineIndex,
          orderNumber: startMatch.orderNumber,
          orderType: startMatch.orderType,
          lines: [line]
        };
        return;
      }

      if (currentBlock) {
        currentBlock.lines.push(line);
        currentBlock.endLineIndex = lineIndex;
      }
    });

    if (currentBlock) {
      itemBlocks.push({
        ...currentBlock,
        rawText: currentBlock.lines.map((entry) => entry.text).join("\n").trim()
      });
    }

    return itemBlocks;
  }

  function sanitizeBlockToken(token) {
    return String(token || "")
      .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9./_-]+$/g, "")
      .trim()
      .toUpperCase();
  }

  function isLikelySizeToken(token) {
    return /^\d{1,2}X\d{1,2}(?:X\d{1,2})?$/i.test(String(token || "").trim());
  }

  function isLikelyItemNumberToken(token) {
    const cleanedToken = sanitizeBlockToken(token);
    if (!cleanedToken || cleanedToken.length < 5) {
      return false;
    }

    if (/^\d{8}$/.test(cleanedToken) || /^\d+$/.test(cleanedToken)) {
      return false;
    }

    if (VALID_ORDER_TYPE_SET.has(cleanedToken) || isLikelySizeToken(cleanedToken)) {
      return false;
    }

    if (/^(?:QTY|QUANTITY|CARTONS?|CTNS?|CTN|EA|SF|PC|PALLET|PAGE|TOTAL)$/i.test(cleanedToken)) {
      return false;
    }

    return /^[A-Z0-9./_-]+$/.test(cleanedToken) && /\d/.test(cleanedToken);
  }

  function tokenizeBlockText(text) {
    return String(text || "")
      .split(/\s+/)
      .map(sanitizeBlockToken)
      .filter(Boolean);
  }

  function scoreItemNumberCandidate(token) {
    const cleanedToken = sanitizeBlockToken(token);
    if (!isLikelyItemNumberToken(cleanedToken)) {
      return -1;
    }

    let score = 0;
    if (/[A-Z]/.test(cleanedToken) && /\d/.test(cleanedToken)) {
      score += 4;
    }
    if (/[./_-]/.test(cleanedToken)) {
      score += 1;
    }
    if (cleanedToken.length >= 8) {
      score += 1;
    }

    return score;
  }

  function extractItemNumberFromBlock(blockText, orderNumber, orderType) {
    const labeledMatch = String(blockText || "").match(
      /\b(?:item|sku|item\s*#|item number|product code)\s*[:#]?\s*([A-Z0-9./_-]{5,})\b/i
    );

    if (labeledMatch) {
      const labeledItemNumber = sanitizeBlockToken(labeledMatch[1]);
      if (isLikelyItemNumberToken(labeledItemNumber)) {
        return {
          itemNumber: labeledItemNumber,
          source: "labeled",
          score: 8
        };
      }
    }

    const tokens = tokenizeBlockText(blockText);
    const orderIndex = tokens.findIndex((token) => token === sanitizeBlockToken(orderNumber));
    const typeIndex = tokens.findIndex(
      (token, tokenIndex) => tokenIndex >= Math.max(orderIndex, 0) && normalizeOrderType(token) === orderType
    );
    let bestCandidate = null;

    tokens.forEach((token, tokenIndex) => {
      const baseScore = scoreItemNumberCandidate(token);
      if (baseScore < 0) {
        return;
      }

      const isAfterOrderType = typeIndex !== -1 && tokenIndex > typeIndex;
      const distancePenalty = typeIndex === -1 || !isAfterOrderType ? 0 : Math.max(0, tokenIndex - typeIndex - 4);
      const score = baseScore + (isAfterOrderType ? 2 : 0) - distancePenalty;

      if (!bestCandidate || score > bestCandidate.score) {
        bestCandidate = {
          itemNumber: token,
          source: isAfterOrderType ? "ordered-token" : "token",
          score
        };
      }
    });

    return bestCandidate || { itemNumber: "", source: "missing", score: 0 };
  }

  function cleanupDescriptionCandidate(text, context) {
    let cleanedText = String(text || "");

    cleanedText = cleanedText.replace(
      /\b(?:description|desc|item|sku|item\s*#|item number|product code|pick qty|qty|quantity|uom|cartons?|ctns?|ctn|ct|pieces?|pcs?|pc|ea|each|sf|sqft|s\/f|sq\.?\s*ft|square\s+(?:foot|feet))\b\s*[:#]?/gi,
      " "
    );
    cleanedText = cleanedText.replace(/\|/g, " ");

    if (context.orderNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.orderNumber)}\\b`, "g"), " ");
    }

    if (context.orderType) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.orderType)}\\b`, "gi"), " ");
    }

    if (context.itemNumber) {
      cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(context.itemNumber)}\\b`, "g"), " ");
    }

    [context.quantity, context.cartonsQty, context.piecesQty, context.squareFeetQty, context.otherQty].forEach((value) => {
      if (value) {
        cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(String(value))}\\b`, "g"), " ");
      }
    });

    [context.uom, "CT", "PC", "EA", "SF", "OTHER"].forEach((value) => {
      if (value) {
        cleanedText = cleanedText.replace(new RegExp(`\\b${escapeRegExp(String(value))}\\b`, "gi"), " ");
      }
    });

    cleanedText = cleanupLooseProductText(cleanedText);
    cleanedText = cleanedText.replace(new RegExp(`\\b${QUANTITY_VALUE_REGEX_SOURCE}\\b`, "g"), " ");
    return cleanedText.replace(/\s+/g, " ").trim();
  }

  function isHumanReadableDescriptionCandidate(text, itemNumber) {
    const normalizedText = String(text || "").trim();
    if (!normalizedText || normalizedText === sanitizeBlockToken(itemNumber)) {
      return false;
    }

    if (!/\s/.test(normalizedText) || !/[A-Za-z]/.test(normalizedText)) {
      return false;
    }

    if (PDF_IGNORED_LINE_PATTERN.test(normalizedText)) {
      return false;
    }

    const tokens = normalizedText.split(/\s+/);
    const humanTokens = tokens.filter(
      (token) => /[A-Za-z]/.test(token) && !isLikelyItemNumberToken(token) && !/^\d+$/.test(token)
    );

    if (humanTokens.length < 2) {
      return false;
    }

    return looksLikeProductDescriptionText(normalizedText) || /\b\d{1,2}X\d{1,2}(?:X\d{1,2})?\b/i.test(normalizedText);
  }

  function isDescriptionContinuationText(text, itemNumber) {
    const normalizedText = String(text || "").trim();
    if (!normalizedText || normalizedText === sanitizeBlockToken(itemNumber)) {
      return false;
    }

    if (PDF_IGNORED_LINE_PATTERN.test(normalizedText)) {
      return false;
    }

    if (isLikelyItemNumberToken(normalizedText)) {
      return false;
    }

    if (new RegExp(`^${QUANTITY_VALUE_REGEX_SOURCE}$`).test(normalizedText)) {
      return false;
    }

    return (
      /\b\d{1,2}X\d{1,2}(?:X\d{1,2})?\b/i.test(normalizedText) ||
      (/[A-Za-z]/.test(normalizedText) && normalizedText.split(/\s+/).length <= 6)
    );
  }

  function scoreDescriptionCandidate(text) {
    const normalizedText = String(text || "").trim();
    if (!normalizedText) {
      return 0;
    }

    let score = 0;

    if (looksLikeProductDescriptionText(normalizedText)) {
      score += 3;
    }

    if (PRODUCT_HINT_PATTERN.test(normalizedText)) {
      score += 3;
    }

    if (/\b\d{1,2}X\d{1,2}(?:X\d{1,2})?\b/i.test(normalizedText)) {
      score += 2;
    }

    if (normalizedText.split(/\s+/).length >= 2) {
      score += 1;
    }

    if (/\b(?:qty|uom|cartons?|ctns?|ct|pieces?|pcs?|ea|sf|sqft|s\/f|square\s+(?:foot|feet)|pc|pallet|page|total|tracking|carrier|ship)\b/i.test(normalizedText)) {
      score -= 4;
    }

    return score;
  }

  function extractDescriptionFromBlock(blockLines, context) {
    const descriptionParts = [];
    const pendingDescriptionParts = [];

    function pushUniquePart(parts, value) {
      const normalizedValue = normalizeText(value);
      if (!parts.some((part) => normalizeText(part) === normalizedValue)) {
        parts.push(value);
      }
    }

    blockLines.forEach((line) => {
      const cleanedCandidate = cleanupDescriptionCandidate(line.text, context);
      if (!cleanedCandidate) {
        return;
      }

      const isPrimaryDescription = isHumanReadableDescriptionCandidate(cleanedCandidate, context.itemNumber);
      const isContinuation = isDescriptionContinuationText(cleanedCandidate, context.itemNumber);

      if (isPrimaryDescription) {
        if (pendingDescriptionParts.length > 0 && descriptionParts.length === 0) {
          pendingDescriptionParts.forEach((part) => pushUniquePart(descriptionParts, part));
        }
        pushUniquePart(descriptionParts, cleanedCandidate);
        return;
      }

      if (!isContinuation) {
        return;
      }

      if (descriptionParts.length > 0) {
        pushUniquePart(descriptionParts, cleanedCandidate);
      } else {
        pushUniquePart(pendingDescriptionParts, cleanedCandidate);
      }
    });

    if (descriptionParts.length === 0 && pendingDescriptionParts.length > 0) {
      pendingDescriptionParts.forEach((part) => pushUniquePart(descriptionParts, part));
    }

    const mergedDescription = descriptionParts.join(" ").replace(/\s+/g, " ").trim();
    const mergedScore = scoreDescriptionCandidate(mergedDescription);
    const bestCandidate = mergedDescription
      ? {
          text: mergedDescription,
          score: mergedScore
        }
      : null;

    return {
      productDescription: bestCandidate ? bestCandidate.text : "Needs review",
      source: bestCandidate && bestCandidate.score >= 5 ? "detected" : bestCandidate ? "guessed" : "missing",
      score: bestCandidate ? bestCandidate.score : 0,
      candidates: descriptionParts.slice(0, 5)
    };
  }

  function extractQuantityAndUomFromBlock(blockText, orderNumber, orderType, itemNumber) {
    return extractQuantityAndUomDetails(blockText, orderNumber, orderType, itemNumber);
  }

  function buildConfidenceDetails(orderNumber, orderType, itemNumberDetails, descriptionDetails, countDetails, extractionDetails) {
    const confidenceIssues = [];
    const extractionMethod = extractionDetails && extractionDetails.extractionMethod ? extractionDetails.extractionMethod : "text PDF";
    const ocrConfidence =
      extractionDetails && Number.isFinite(extractionDetails.ocrConfidence)
        ? Math.round(extractionDetails.ocrConfidence)
        : null;
    const hasAllCoreFields = Boolean(
      orderNumber &&
      orderType &&
      itemNumberDetails.itemNumber &&
      descriptionDetails.productDescription !== "Needs review" &&
      countDetails.hasAnyQuantity
    );

    if (!itemNumberDetails.itemNumber) {
      confidenceIssues.push("missing item number");
    }

    if (descriptionDetails.productDescription === "Needs review") {
      confidenceIssues.push("description needs review");
    } else if (descriptionDetails.source !== "detected") {
      confidenceIssues.push("description guessed");
    }

    if (!countDetails.hasAnyQuantity) {
      confidenceIssues.push("missing qty");
    } else if (countDetails.quantitySource === "fallback") {
      confidenceIssues.push("qty guessed from block numbers");
    }

    if (!countDetails.uom) {
      confidenceIssues.push("missing UOM");
    } else if (countDetails.uomSource !== "labeled") {
      confidenceIssues.push("UOM guessed");
    }

    if (extractionMethod === "OCR" && ocrConfidence !== null && ocrConfidence < LOW_OCR_CONFIDENCE_THRESHOLD) {
      confidenceIssues.push(`OCR confidence ${ocrConfidence}%`);
    }

    const confidence = hasAllCoreFields && confidenceIssues.length === 0 ? "high" : "low";

    return {
      confidence,
      confidenceReason:
        confidence === "high"
          ? extractionMethod === "OCR" && ocrConfidence !== null
            ? `Order, type, item, description, and qty were found in the same block. OCR confidence ${ocrConfidence}%.`
            : "Order, type, item, description, and qty were found in the same block."
          : confidenceIssues.length > 0
            ? `Low confidence: ${confidenceIssues.join(", ")}.`
            : "Low confidence: review this block."
    };
  }

  function buildPreviewRowFromBlock(block, defaultPalletLabel, extractionDetails) {
    const itemNumberDetails = extractItemNumberFromBlock(block.rawText, block.orderNumber, block.orderType);
    const countDetails = extractQuantityAndUomFromBlock(
      block.rawText,
      block.orderNumber,
      block.orderType,
      itemNumberDetails.itemNumber
    );
    const descriptionDetails = extractDescriptionFromBlock(block.lines, {
      orderNumber: block.orderNumber,
      orderType: block.orderType,
      itemNumber: itemNumberDetails.itemNumber,
      quantity: countDetails.quantity,
      uom: countDetails.uom,
      cartonsQty: countDetails.cartonsQty,
      piecesQty: countDetails.piecesQty,
      squareFeetQty: countDetails.squareFeetQty,
      otherQty: countDetails.otherQty
    });
    const detectedPalletIdentifiers = uniqueValues([defaultPalletLabel]);
    const detectedPalletLp = block.palletLp || extractPalletLpFromText(block.rawText) || extractionDetails.pagePalletLp || "";
    const confidenceDetails = buildConfidenceDetails(
      block.orderNumber,
      block.orderType,
      itemNumberDetails,
      descriptionDetails,
      countDetails,
      extractionDetails
    );
    const previewRow = createPreviewRow(
      {
        id: createRowId(`pdf-${block.pageNumber}-${block.blockNumber}`),
        blockId: block.id,
        sourcePage: block.pageNumber,
        pageNumber: block.pageNumber,
        pageLabel: formatPalletLabel(defaultPalletLabel),
        palletNumber: defaultPalletLabel,
        palletLp: detectedPalletLp,
        orderNumber: block.orderNumber,
        orderType: block.orderType,
        itemNumber: itemNumberDetails.itemNumber,
        productDescription: descriptionDetails.productDescription,
        quantity: countDetails.quantity,
        uom: countDetails.uom,
        cartonsQty: countDetails.cartonsQty,
        piecesQty: countDetails.piecesQty,
        squareFeetQty: countDetails.squareFeetQty,
        otherQty: countDetails.otherQty,
        displayQty: countDetails.displayQty,
        confidence: confidenceDetails.confidence,
        confidenceReason: confidenceDetails.confidenceReason,
        extractionMethod: extractionDetails.extractionMethod,
        ocrConfidence: extractionDetails.ocrConfidence
      },
      block.blockNumber
    );

    return {
      row: previewRow,
      debugBlock: {
        id: block.id,
        label: `Block ${block.blockNumber}`,
        rawText: block.rawText,
        extractionMethod: extractionDetails.extractionMethod,
        ocrConfidence:
          Number.isFinite(extractionDetails.ocrConfidence) ? Math.round(extractionDetails.ocrConfidence) : null,
        confidence: confidenceDetails.confidence,
        confidenceReason: confidenceDetails.confidenceReason,
        detections: {
          orderNumbers: [block.orderNumber].filter(Boolean),
          orderTypes: [block.orderType].filter(Boolean),
          palletIdentifiers: detectedPalletIdentifiers,
          palletLp: detectedPalletLp,
          itemNumber: itemNumberDetails.itemNumber,
          itemNumberSource: itemNumberDetails.source,
          quantity: countDetails.quantity,
          quantitySource: countDetails.quantitySource,
          uom: countDetails.uom,
          uomSource: countDetails.uomSource,
          cartonsQty: countDetails.cartonsQty,
          piecesQty: countDetails.piecesQty,
          squareFeetQty: countDetails.squareFeetQty,
          otherQty: countDetails.otherQty,
          displayQty: countDetails.displayQty,
          candidateProductDescriptions: descriptionDetails.candidates,
          productDescription: descriptionDetails.productDescription
        }
      }
    };
  }

  function buildPreviewRowsFromPage(lines, pageNumber, options) {
    const pageOptions = options || {};
    const rawText = lines.map((line) => line.text).join("\n").trim();
    const extractionMethod = pageOptions.extractionMethod || "text PDF";
    const ocrConfidence = Number.isFinite(pageOptions.ocrConfidence) ? Math.round(pageOptions.ocrConfidence) : null;
    const detectedOrderNumbers = uniqueValues(rawText.match(/\b\d{8}\b/g) || []);
    const detectedOrderTypes = uniqueValues(
      (rawText.match(/\b(?:SI|S6|S7|C8)\b/gi) || []).map((value) => safeUpper(value))
    );
    const detectedPalletIdentifiers = extractPalletIdentifiersFromText(rawText);
    const pagePalletNumber = buildPagePalletNumber(pageNumber);
    const pagePalletLp = extractPalletLpFromText(rawText);
    const defaultPalletLabel = pagePalletNumber;
    const itemBlocks = splitPageIntoItemBlocks(lines, pageNumber);
    const parsedBlocks = itemBlocks.map((block) =>
      buildPreviewRowFromBlock(block, defaultPalletLabel, {
        extractionMethod,
        ocrConfidence,
        pagePalletLp
      })
    );
    const candidateProductDescriptions = uniqueValues(
      parsedBlocks
        .flatMap((block) => block.debugBlock.detections.candidateProductDescriptions)
        .concat(detectCandidateProductDescriptions(lines))
    ).slice(0, 10);
    const pageRows = dedupePreviewRows(parsedBlocks.map((block) => block.row));

    const needsOcr = extractionMethod === "text PDF" && needsOcrForRawText(rawText);
    const pageWarning = buildPageWarning({
      rawText,
      pageRows,
      needsOcr,
      extractionMethod,
      ocrConfidence
    });

    return {
      pageNumber,
      pageLabel: formatPalletLabel(defaultPalletLabel),
      defaultPalletLabel,
      palletLp: pagePalletLp,
      rawText,
      needsOcr,
      extractionMethod,
      ocrConfidence,
      warning: pageWarning,
      blocks: parsedBlocks.map((block) => block.debugBlock),
      detections: {
        orderNumbers: detectedOrderNumbers,
        orderTypes: detectedOrderTypes,
        palletIdentifiers: [defaultPalletLabel],
        palletLp: pagePalletLp,
        candidateProductDescriptions
      },
      rows: pageRows
    };
  }

  function parseRawTextPage(rawText) {
    const normalizedRawText = String(rawText || "").replace(/\r\n/g, "\n").trim();
    const parsedPage = buildPreviewRowsFromPage(buildLinesFromRawText(normalizedRawText), 1, {
      extractionMethod: "raw text"
    });

    return {
      sourceName: "Raw Text Test",
      shipDate: extractShipmentDateFromText(normalizedRawText) || "Raw Text Test",
      ocrWarning: "",
      ocrPagesCount: 0,
      textPagesCount: 0,
      pages: [parsedPage]
    };
  }

  function getPdfLibrary() {
    const pdfLibrary = window.pdfjsLib;
    if (!pdfLibrary) {
      throw new Error("PDF parsing library did not load. Refresh the page and try again.");
    }

    pdfLibrary.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
    return pdfLibrary;
  }

  function getOcrLibrary() {
    const ocrLibrary = window.Tesseract;
    if (!ocrLibrary || typeof ocrLibrary.createWorker !== "function") {
      throw new Error("OCR library did not load. Refresh the page and try again.");
    }

    return ocrLibrary;
  }

  async function createOcrWorker() {
    const ocrLibrary = getOcrLibrary();
    return ocrLibrary.createWorker("eng", 1, {
      workerPath: OCR_WORKER_SRC,
      langPath: OCR_LANG_PATH,
      corePath: OCR_CORE_PATH
    });
  }

  function normalizeRecognizedText(text) {
    return String(text || "").replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").trim();
  }

  async function renderPdfPageToCanvas(page, scale) {
    const viewport = page.getViewport({ scale: scale || OCR_RENDER_SCALE });
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });

    if (!context) {
      throw new Error("Unable to create a PDF render canvas for OCR.");
    }

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    await page.render({
      canvasContext: context,
      viewport
    }).promise;

    return canvas;
  }

  async function recognizeCanvasWithOcr(worker, canvas, progressLabel, onProgress) {
    if (typeof onProgress === "function") {
      onProgress(`${progressLabel}: running OCR...`);
    }

    const result = await worker.recognize(canvas);
    const text = normalizeRecognizedText(result && result.data ? result.data.text : "");
    const confidence = result && result.data && Number.isFinite(Number(result.data.confidence))
      ? Math.round(Number(result.data.confidence))
      : null;

    return {
      text,
      confidence
    };
  }

  function getFileType(file) {
    return String((file && file.type) || "").toLowerCase();
  }

  function isHeicFile(file) {
    const extension = getFileExtension(file && file.name);
    const fileType = getFileType(file);
    return extension === "heic" || extension === "heif" || fileType === "image/heic" || fileType === "image/heif";
  }

  async function normalizeImageFileForOcr(file) {
    if (!isHeicFile(file)) {
      return file;
    }

    if (typeof window.heic2any !== "function") {
      throw new Error("HEIC conversion is not available in this browser.");
    }

    const convertedBlob = await window.heic2any({
      blob: file,
      toType: "image/png"
    });

    return Array.isArray(convertedBlob) ? convertedBlob[0] : convertedBlob;
  }

  async function renderImageBlobToCanvas(blob) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });

    if (!context) {
      throw new Error("Unable to create an image render canvas for OCR.");
    }

    if (typeof window.createImageBitmap === "function") {
      const bitmap = await window.createImageBitmap(blob);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      if (typeof bitmap.close === "function") {
        bitmap.close();
      }
      return canvas;
    }

    const objectUrl = URL.createObjectURL(blob);

    try {
      const image = await new Promise((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("Unable to decode the uploaded image."));
        element.src = objectUrl;
      });

      canvas.width = image.naturalWidth || image.width;
      canvas.height = image.naturalHeight || image.height;
      context.drawImage(image, 0, 0);
      return canvas;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function parseShipmentPdf(file, onProgress) {
    const pdfLibrary = getPdfLibrary();
    const fileBuffer = await file.arrayBuffer();
    const pdfDocument = await pdfLibrary.getDocument({ data: fileBuffer }).promise;
    const pages = [];
    let detectedShipmentDate = "";
    let ocrWorker = null;

    try {
      for (let pageIndex = 1; pageIndex <= pdfDocument.numPages; pageIndex += 1) {
        const page = await pdfDocument.getPage(pageIndex);
        const textContent = await page.getTextContent();
        const textLines = groupPdfItemsIntoLines(textContent.items);
        const textParsedPage = buildPreviewRowsFromPage(textLines, pageIndex, {
          extractionMethod: "text PDF"
        });
        let parsedPage = textParsedPage;

        if (!normalizeText(textParsedPage.rawText) || textParsedPage.needsOcr) {
          if (!ocrWorker) {
            if (typeof onProgress === "function") {
              onProgress("Starting OCR...");
            }
            ocrWorker = await createOcrWorker();
          }

          const pageCanvas = await renderPdfPageToCanvas(page, OCR_RENDER_SCALE);
          const ocrResult = await recognizeCanvasWithOcr(
            ocrWorker,
            pageCanvas,
            `OCR page ${pageIndex} of ${pdfDocument.numPages}`,
            onProgress
          );

          parsedPage = buildPreviewRowsFromPage(buildLinesFromRawText(ocrResult.text), pageIndex, {
            extractionMethod: "OCR",
            ocrConfidence: ocrResult.confidence
          });
        }

        if (!detectedShipmentDate && parsedPage.rawText) {
          detectedShipmentDate = extractShipmentDateFromText(parsedPage.rawText);
        }

        pages.push(parsedPage);
      }
    } finally {
      if (ocrWorker) {
        await ocrWorker.terminate();
      }
    }

    const pagesWithRawText = pages.filter((page) => normalizeText(page.rawText));
    const ocrPages = pages.filter((page) => page.extractionMethod === "OCR");
    const lowConfidenceOcrPages = ocrPages.filter(
      (page) => page.ocrConfidence !== null && page.ocrConfidence < LOW_OCR_CONFIDENCE_THRESHOLD
    );

    if (pagesWithRawText.length === 0) {
      throw new Error("This PDF appears image-based and OCR returned very little text.");
    }

    const ocrWarning = lowConfidenceOcrPages.length > 0
      ? `OCR confidence is low on ${lowConfidenceOcrPages.length} page${lowConfidenceOcrPages.length === 1 ? "" : "s"}. Review highlighted rows carefully.`
      : "";

    return {
      sourceName: file.name,
      shipDate: detectedShipmentDate || "Imported PDF",
      ocrWarning,
      ocrPagesCount: ocrPages.length,
      textPagesCount: pages.length - ocrPages.length,
      pages
    };
  }

  async function parseImageFile(file, onProgress) {
    if (typeof onProgress === "function") {
      onProgress("Preparing image for OCR...");
    }

    const normalizedImageBlob = await normalizeImageFileForOcr(file);
    const imageCanvas = await renderImageBlobToCanvas(normalizedImageBlob);
    const ocrWorker = await createOcrWorker();

    try {
      const ocrResult = await recognizeCanvasWithOcr(ocrWorker, imageCanvas, "OCR image", onProgress);
      const parsedPage = buildPreviewRowsFromPage(buildLinesFromRawText(ocrResult.text), 1, {
        extractionMethod: "OCR",
        ocrConfidence: ocrResult.confidence
      });
      const detectedShipmentDate = extractShipmentDateFromText(parsedPage.rawText);

      return {
        sourceName: file.name,
        shipDate: detectedShipmentDate || "Imported Image",
        ocrWarning:
          parsedPage.ocrConfidence !== null && parsedPage.ocrConfidence < LOW_OCR_CONFIDENCE_THRESHOLD
            ? "OCR confidence is low on this image. Review highlighted rows carefully."
            : "",
        ocrPagesCount: 1,
        textPagesCount: 0,
        pages: [parsedPage]
      };
    } finally {
      await ocrWorker.terminate();
    }
  }

  function mapCsvRows(text) {
    const parsedRows = parseCsv(text);
    if (parsedRows.length <= 1) {
      return [];
    }

    const headerRow = parsedRows[0].map(normalizeHeader);
    const columnIndexes = Object.fromEntries(
      Object.entries(COLUMN_ALIASES).map(([columnName, aliases]) => [
        columnName,
        getHeaderIndex(headerRow, aliases.map(normalizeHeader))
      ])
    );

    const hasLegacyQuantityColumns = columnIndexes.quantity !== -1 && columnIndexes.uom !== -1;
    const hasBucketQuantityColumns =
      columnIndexes.cartons_qty !== -1 ||
      columnIndexes.pieces_qty !== -1 ||
      columnIndexes.square_feet_qty !== -1 ||
      columnIndexes.other_qty !== -1;
    const requiredColumns = ["ship_date", "pallet_number", "order_number", "product_description"];

    const missingColumns = requiredColumns.filter((columnName) => columnIndexes[columnName] === -1);
    if (missingColumns.length > 0) {
      throw new Error(`Missing required columns: ${missingColumns.join(", ")}`);
    }

    if (!hasLegacyQuantityColumns && !hasBucketQuantityColumns) {
      throw new Error("Missing required quantity columns. Use quantity + uom or cartons_qty / pieces_qty / square_feet_qty / other_qty.");
    }

    return parsedRows
      .slice(1)
      .filter((row) => row.some((cell) => normalizeText(cell)))
      .map((row, rowIndex) =>
        createAppRow(
          {
            shipDate: safeText(row[columnIndexes.ship_date]),
            sourcePage: columnIndexes.source_page === -1 ? 0 : Number(row[columnIndexes.source_page] || 0),
            palletNumber: safeText(row[columnIndexes.pallet_number]),
            palletLp: columnIndexes.pallet_lp === -1 ? "" : safeText(row[columnIndexes.pallet_lp]),
            orderNumber: safeText(row[columnIndexes.order_number]),
            orderType: columnIndexes.order_type === -1 ? "" : safeText(row[columnIndexes.order_type]),
            itemNumber: columnIndexes.item_number === -1 ? "" : safeText(row[columnIndexes.item_number]),
            productDescription: safeText(row[columnIndexes.product_description]),
            quantity: columnIndexes.quantity === -1 ? "" : row[columnIndexes.quantity],
            uom: columnIndexes.uom === -1 ? "" : row[columnIndexes.uom],
            cartonsQty: columnIndexes.cartons_qty === -1 ? "" : row[columnIndexes.cartons_qty],
            piecesQty: columnIndexes.pieces_qty === -1 ? "" : row[columnIndexes.pieces_qty],
            squareFeetQty: columnIndexes.square_feet_qty === -1 ? "" : row[columnIndexes.square_feet_qty],
            otherQty: columnIndexes.other_qty === -1 ? "" : row[columnIndexes.other_qty]
          },
          rowIndex
        )
      );
  }

  function groupRowsByPallet(rows) {
    const grouped = new Map();

    rows.forEach((row) => {
      const sourceGroupKey = row.sourcePage ? `page-${row.sourcePage}` : row.palletNumber;
      const groupKey = `${row.shipDate}__${sourceGroupKey}`;
      if (!grouped.has(groupKey)) {
        grouped.set(groupKey, {
          key: groupKey,
          shipDate: row.shipDate,
          sourcePage: row.sourcePage || 0,
          palletNumber: row.palletNumber,
          palletLabel: row.palletLabel,
          palletLp: row.palletLp,
          rows: []
        });
      }
      const currentGroup = grouped.get(groupKey);
      currentGroup.rows.push(row);
      if (!currentGroup.palletLp && row.palletLp) {
        currentGroup.palletLp = row.palletLp;
      }
    });

    return Array.from(grouped.values())
      .map((group) => {
        const uniqueOrders = Array.from(new Set(group.rows.map((row) => row.orderDisplay))).sort();
        const quantityTotals = buildQuantityTotals(group.rows);
        const sortedRows = group.rows.slice().sort((left, right) => {
          const orderCompare = left.orderDisplay.localeCompare(right.orderDisplay);
          if (orderCompare !== 0) {
            return orderCompare;
          }
          return left.productDescription.localeCompare(right.productDescription);
        });

        return {
          ...group,
          rows: sortedRows,
          orders: uniqueOrders,
          palletLp: group.palletLp || sortedRows.find((row) => row.palletLp)?.palletLp || "",
          quantityTotals
        };
      })
      .sort((left, right) => {
        const shipDateCompare = compareShipDates(left.shipDate, right.shipDate);
        if (shipDateCompare !== 0) {
          return shipDateCompare;
        }
        if (left.sourcePage && right.sourcePage) {
          return left.sourcePage - right.sourcePage;
        }
        return comparePalletNumbers(left.palletNumber, right.palletNumber);
      });
  }

  function buildSearchResults(rows, mode, query) {
    const trimmedQuery = safeText(query);
    if (!trimmedQuery) {
      return {
        groups: [],
        lineCount: 0,
        palletCount: 0
      };
    }

    const normalizedQuery = normalizeText(trimmedQuery);
    const queryDigits = digitsOnly(trimmedQuery);

    const matchedRows = rows.filter((row) => {
      if (mode === "product") {
        return safeIncludes(row.searchIndex.product, normalizedQuery);
      }

      if (mode === "order") {
        const textMatch = safeIncludes(row.searchIndex.orderText, normalizedQuery);
        const digitMatch = queryDigits ? safeIncludes(row.searchIndex.orderDigits, queryDigits) : false;
        return textMatch || digitMatch;
      }

      const palletTextMatch = safeIncludes(row.searchIndex.palletText, normalizedQuery);
      const palletDigitMatch = queryDigits ? safeIncludes(digitsOnly(row.palletNumber), queryDigits) : false;
      return palletTextMatch || palletDigitMatch;
    });

    const groups = groupRowsByPallet(matchedRows);

    return {
      groups,
      lineCount: matchedRows.length,
      palletCount: groups.length
    };
  }

  function buildExamples(rows) {
    const products = [];
    const orders = [];
    const pallets = [];

    rows.forEach((row) => {
      if (row.productDescription && !products.includes(row.productDescription)) {
        products.push(row.productDescription);
      }
      if (row.orderDisplay && !orders.includes(row.orderDisplay)) {
        orders.push(row.orderDisplay);
      }
      if (row.palletNumber && !pallets.includes(row.palletNumber)) {
        pallets.push(row.palletNumber);
      }
    });

    return {
      product: products.slice(0, 3),
      order: orders.slice(0, 3),
      pallet: pallets.slice(0, 3)
    };
  }

  function validateSingleShipment(rows) {
    const shipDates = Array.from(new Set(rows.map((row) => row.shipDate))).filter(Boolean);
    if (shipDates.length > 1) {
      throw new Error(
        `This app expects a single ship date per upload. Found ${shipDates.length} ship dates: ${shipDates.join(", ")}.`
      );
    }
    return rows;
  }

  function parseShipmentCsv(text) {
    return validateSingleShipment(mapCsvRows(text));
  }

  function getFileExtension(fileName) {
    const fileNameParts = String(fileName || "").toLowerCase().split(".");
    return fileNameParts.length > 1 ? fileNameParts[fileNameParts.length - 1] : "";
  }

  function isPdfFile(file) {
    return file.type === "application/pdf" || getFileExtension(file.name) === "pdf";
  }

  function isImageFile(file) {
    const extension = getFileExtension(file && file.name);
    const fileType = getFileType(file);

    return (
      fileType.startsWith("image/") ||
      ["jpg", "jpeg", "png", "webp", "bmp", "gif", "heic", "heif"].includes(extension)
    );
  }

  function formatNumber(value) {
    return numberFormatter.format(value || 0);
  }

  function SummaryCard(props) {
    return h(
      "div",
      { className: "summary-card" },
      h("span", { className: "summary-label" }, props.label),
      h("strong", { className: "summary-value" }, props.value)
    );
  }

  function ExampleButton(props) {
    return h(
      "button",
      {
        className: "example-button",
        type: "button",
        onClick: props.onClick
      },
      props.value
    );
  }

  function ResultRow(props) {
    const { row } = props;

    return h(
      "div",
      { className: "result-row" },
      h(
        "div",
        { className: "result-row-main" },
        h("strong", { className: "product-name" }, row.productDescription),
        h(
          "div",
          { className: "result-row-meta" },
          h("span", { className: "badge badge-soft" }, row.orderDisplay || row.orderNumber || "Order"),
          row.orderType ? h("span", { className: "badge" }, row.orderType) : null,
          row.itemNumber ? h("span", { className: "detail-pill" }, row.itemNumber) : null
        )
      ),
      h(
        "div",
        { className: "result-row-stats" },
        h("span", null, row.displayQty || formatQuantityWithUom(row.quantity, row.uom))
      )
    );
  }

  function ResultCard(props) {
    const { group, index, mode } = props;
    const cardTitle =
      mode === "order"
        ? `${group.palletLabel}`
        : mode === "product"
          ? `${group.palletLabel}`
          : `${group.palletLabel}`;

    return h(
      "article",
      {
        className: "result-card",
        style: { animationDelay: `${index * 60}ms` }
      },
      h(
        "div",
        { className: "result-card-top" },
        h(
          "div",
          null,
          h("span", { className: "eyebrow" }, group.shipDate),
          h("h3", { className: "result-card-title" }, cardTitle),
          group.sourcePage
            ? h("div", { className: "muted-text" }, `Source page ${group.sourcePage}${group.palletLp ? ` • LP ${group.palletLp}` : ""}`)
            : group.palletLp
              ? h("div", { className: "muted-text" }, `LP ${group.palletLp}`)
              : null
        ),
        h(
          "div",
          { className: "result-card-summary" },
          h("span", { className: "summary-pill" }, `${group.rows.length} lines`),
          h("span", { className: "summary-pill" }, `${group.orders.length} orders`)
        )
      ),
      h(
        "div",
        { className: "tag-row" },
        group.orders.map((order) => h("span", { className: "tag", key: order }, order))
      ),
      h(
        "div",
        { className: "result-list" },
        group.rows.map((row) => h(ResultRow, { key: row.id, row }))
      ),
      h(
        "div",
        { className: "result-card-footer" },
        h("span", null, `${formatQuantityTotals(group.quantityTotals)} total`)
      )
    );
  }

  function GuidanceState(props) {
    return h(
      "section",
      { className: "empty-state" },
      h("h2", null, props.title),
      props.description ? h("p", null, props.description) : null,
      props.children
    );
  }

  function LandingPage(props) {
    return h(
      "section",
      { className: "landing-page" },
      h(
        "div",
        { className: "landing-content" },
        h("h1", { className: "landing-title" }, "Dalton's Tile Search"),
        h(
          "label",
          { className: "upload-button landing-upload-button", htmlFor: "csv-upload" },
          props.isParsingPdf ? "Processing..." : "Upload CSV, PDF, or Image"
        ),
        h(
          "button",
          {
            className: "secondary-button landing-clear-button",
            type: "button",
            onClick: props.onClear
          },
          "Clear Data"
        )
      )
    );
  }

  function groupResultRowsByOrder(rows) {
    const groupedRows = new Map();

    (rows || []).forEach((row) => {
      const orderKey = safeUpper(row.orderDisplay || row.orderNumber) || "ORDER";
      if (!groupedRows.has(orderKey)) {
        groupedRows.set(orderKey, []);
      }
      groupedRows.get(orderKey).push(row);
    });

    return Array.from(groupedRows.entries()).map(([orderLabel, orderRows]) => ({
      orderLabel,
      rows: orderRows
    }));
  }

  function getResultCardTitle(group, mode, query) {
    if (mode === "pallet") {
      return `Pallet ${group.palletNumber}`;
    }

    if (mode === "order") {
      const orderLabel =
        safeUpper(group.orders[0]) ||
        safeUpper(query) ||
        (group.rows[0] ? safeUpper(group.rows[0].orderDisplay || group.rows[0].orderNumber) : "");
      return `Order ${orderLabel}`.trim();
    }

    if (mode === "product") {
      return `Pallet ${group.palletNumber || "Unknown"}`;
    }

    const uniqueProducts = uniqueValues((group.rows || []).map((row) => row.productDescription));
    if (uniqueProducts.length === 1) {
      return uniqueProducts[0];
    }

    const matchingProduct = (group.rows || []).find(
      (row) => normalizeText(row.productDescription) === normalizeText(query)
    );
    return matchingProduct ? matchingProduct.productDescription : safeText(query) || uniqueProducts[0] || "Product";
  }

  function getResultCardContext(group, mode) {
    const contextParts = [];

    if (mode !== "pallet" && group.palletNumber) {
      contextParts.push(`Pallet ${group.palletNumber}`);
    }

    if (group.sourcePage) {
      contextParts.push(`Source page ${group.sourcePage}`);
    }

    if (group.palletLp) {
      contextParts.push(`LP ${group.palletLp}`);
    }

    return contextParts.join(" | ");
  }

  function ResultRow(props) {
    const { row, showProductName } = props;

    return h(
      "div",
      { className: "result-row" },
      h(
        "div",
        { className: "result-row-main" },
        showProductName ? h("div", { className: "product-name" }, row.productDescription) : null,
        row.itemNumber
          ? h(
              "div",
              { className: "result-row-meta result-item-meta" },
              h("span", { className: "muted-text" }, `Item ${row.itemNumber}`)
            )
          : null
      ),
      h(
        "div",
        { className: "result-row-stats" },
        h("span", null, row.displayQty || formatQuantityWithUom(row.quantity, row.uom))
      )
    );
  }

  function ResultCard(props) {
    const { group, index, mode, query } = props;
    const cardTitle = getResultCardTitle(group, mode, query);
    const cardContext = getResultCardContext(group, mode);
    const orderGroups = groupResultRowsByOrder(group.rows);
    const uniqueProducts = uniqueValues(group.rows.map((row) => row.productDescription));
    const hideRepeatedProductName =
      mode === "product" &&
      uniqueProducts.length === 1 &&
      normalizeText(uniqueProducts[0]) === normalizeText(cardTitle);

    return h(
      "article",
      {
        className: "result-card",
        style: { animationDelay: `${index * 60}ms` }
      },
      h(
        "div",
        { className: "result-card-top" },
        h(
          "div",
          null,
          h("span", { className: "eyebrow" }, group.shipDate),
          h("h3", { className: "result-card-title" }, cardTitle),
          cardContext ? h("div", { className: "muted-text result-card-context" }, cardContext) : null
        ),
        h(
          "div",
          { className: "result-card-summary" },
          h("span", { className: "summary-pill" }, `${group.rows.length} lines`),
          h("span", { className: "summary-pill" }, `${group.orders.length} orders`)
        )
      ),
      h(
        "div",
        { className: "result-list" },
        orderGroups.map((orderGroup) =>
          h(
            "section",
            { className: "result-order-group", key: `${group.key}-${orderGroup.orderLabel}` },
            mode !== "order"
              ? h("div", { className: "result-order-label" }, orderGroup.orderLabel)
              : null,
            orderGroup.rows.map((row) =>
              h(ResultRow, {
                key: row.id,
                row,
                showProductName: !(hideRepeatedProductName && orderGroup.rows.length === group.rows.length)
              })
            )
          )
        )
      ),
      h(
        "div",
        { className: "result-card-footer" },
        h("span", null, `${formatQuantityTotals(group.quantityTotals)} total`)
      )
    );
  }

  function PalletBrowserCard(props) {
    const { group, onSelect } = props;
    const palletTitle = `Pallet ${group.palletNumber || "Unknown"}`;

    return h(
      "button",
      {
        type: "button",
        className: "pallet-browser-card",
        onClick: () => onSelect(group.palletNumber)
      },
      h("div", { className: "pallet-browser-title" }, palletTitle),
      h(
        "div",
        { className: "pallet-browser-meta" },
        h("span", null, `${group.rows.length} lines`),
        h("span", null, `${group.orders.length} orders`)
      ),
      group.palletLp ? h("div", { className: "pallet-browser-reference" }, `LP ${group.palletLp}`) : null
    );
  }

  function flattenPendingImportRows(pendingImport) {
    return pendingImport ? pendingImport.pages.flatMap((page) => page.rows) : [];
  }

  function groupPreviewRowsByPallet(rows, fallbackPalletLabel) {
    const groupedRows = new Map();

    rows.forEach((row) => {
      const palletKey = row.sourcePage ? `page-${row.sourcePage}` : safeText(row.palletNumber) || fallbackPalletLabel;
      if (!groupedRows.has(palletKey)) {
        groupedRows.set(palletKey, {
          palletKey,
          palletNumber: safeText(row.palletNumber) || fallbackPalletLabel,
          palletLp: safeText(row.palletLp || row.pallet_lp),
          rows: []
        });
      }
      const currentGroup = groupedRows.get(palletKey);
      currentGroup.rows.push(row);
      if (!currentGroup.palletLp && safeText(row.palletLp || row.pallet_lp)) {
        currentGroup.palletLp = safeText(row.palletLp || row.pallet_lp);
      }
    });

    return Array.from(groupedRows.values()).map((group) => ({
      palletKey: group.palletKey,
      palletLabel: formatPalletLabel(group.palletNumber),
      palletLp: group.palletLp,
      rows: group.rows
    }));
  }

  function renderDebugValueList(values, emptyLabel) {
    if (!values || values.length === 0) {
      return h("span", { className: "muted-text" }, emptyLabel);
    }

    return h(
      "div",
      { className: "debug-pill-row" },
      values.map((value) => h("span", { className: "summary-pill", key: value }, value))
    );
  }

  function renderConfidencePill(confidence, reason, key) {
    const normalizedConfidence = safeLower(confidence || "low") === "high" ? "high" : "low";
    return h(
      "span",
      {
        key: key || normalizedConfidence,
        className:
          normalizedConfidence === "high"
            ? "preview-meta-text preview-meta-text-strong"
            : "preview-meta-text preview-meta-text-alert",
        title: reason || ""
      },
      normalizedConfidence === "high" ? "High confidence" : "Low confidence"
    );
  }

  function renderExtractionMethodPill(extractionMethod, key) {
    return h(
      "span",
      {
        key: key || extractionMethod,
        className: "preview-meta-text"
      },
      extractionMethod || "text PDF"
    );
  }

  function renderOcrConfidencePill(ocrConfidence, extractionMethod, key) {
    if (extractionMethod !== "OCR" || !Number.isFinite(ocrConfidence)) {
      return null;
    }

    return h(
      "span",
      {
        key: key || `ocr-${ocrConfidence}`,
        className:
          ocrConfidence < LOW_OCR_CONFIDENCE_THRESHOLD
            ? "preview-meta-text preview-meta-text-alert"
            : "preview-meta-text preview-meta-text-strong"
      },
      `OCR ${ocrConfidence}%`
    );
  }

  function renderReviewMetaItem(label, value, key) {
    return h(
      "span",
      {
        key,
        className: "review-meta-item"
      },
      h("span", { className: "review-meta-label" }, `${label}:`),
      " ",
      value
    );
  }

  function ImportPreview(props) {
    const { importData, onAddRow, onCancel, onDeleteRow, onFieldChange, onSave } = props;
    const allPreviewRows = flattenPendingImportRows(importData);
    const totalRows = allPreviewRows.length;
    const reviewRowCount = countRowsNeedingReview(allPreviewRows);

    return h(
      "section",
      { className: "preview-card" },
      h(
        "div",
        { className: "preview-header" },
        h("h2", { className: "results-title" }, "Review Import"),
        h(
          "div",
          { className: "action-row" },
          h(
            "button",
            {
              className: "secondary-button",
              type: "button",
              onClick: onAddRow
            },
            "Add Row"
          ),
          h(
            "button",
            {
              className: "secondary-button secondary-button-muted",
              type: "button",
              onClick: onCancel
            },
            "Cancel"
          ),
          h(
            "button",
            {
              className: "upload-button",
              type: "button",
              onClick: onSave
            },
            "Save Import"
          )
        )
      ),
      h(
        "div",
        { className: "status-row" },
        h("span", { className: "summary-pill" }, importData.sourceName),
        h("span", { className: "summary-pill" }, importData.shipDate || "Imported PDF"),
        h("span", { className: "summary-pill" }, `${importData.pages.length} pages`),
        h("span", { className: "summary-pill" }, `${totalRows} rows`),
        reviewRowCount ? h("span", { className: "summary-pill" }, `${reviewRowCount} need review`) : null,
        importData.textPagesCount ? h("span", { className: "summary-pill" }, `${importData.textPagesCount} text`) : null,
        importData.ocrPagesCount ? h("span", { className: "summary-pill" }, `${importData.ocrPagesCount} OCR`) : null
      ),
      reviewRowCount
        ? h(
            "div",
            { className: "message-banner warning" },
            h("p", { className: "muted-text" }, `${reviewRowCount} row${reviewRowCount === 1 ? "" : "s"} need review before or after saving.`)
          )
        : null,
      importData.ocrWarning
        ? h(
            "div",
            { className: "message-banner warning" },
            h("p", { className: "muted-text" }, importData.ocrWarning)
          )
        : null,
      h(
        "div",
        { className: "page-preview-list" },
        importData.pages.map((page) =>
          h(
            "section",
            { className: "page-preview-section", key: page.pageNumber },
            h(
              "div",
              { className: "page-preview-header" },
              h(
                "div",
                { className: "page-preview-title" },
                h("h3", { className: "page-preview-heading" }, page.pageLabel),
                h(
                  "div",
                  { className: "review-meta-row" },
                  renderReviewMetaItem("Rows", `${page.rows.length}`, `${page.pageNumber}-rows`),
                  renderReviewMetaItem("Method", renderExtractionMethodPill(page.extractionMethod, `${page.pageNumber}-method`), `${page.pageNumber}-method-item`),
                  page.ocrConfidence !== null && page.extractionMethod === "OCR"
                    ? renderReviewMetaItem(
                        "OCR",
                        renderOcrConfidencePill(page.ocrConfidence, page.extractionMethod, `${page.pageNumber}-ocr`),
                        `${page.pageNumber}-ocr-item`
                      )
                    : null
                )
              ),
              h(
                "button",
                {
                  className: "secondary-button",
                  type: "button",
                  onClick: () => onAddRow(page.pageNumber)
                },
                "Add Row"
              )
            ),
            page.warning
              ? h(
                  "div",
                  { className: "message-banner warning" },
                  h("p", { className: "muted-text" }, page.warning)
                )
              : null,
            h(
              "div",
              { className: "simple-review-meta" },
              h(
                "div",
                { className: "review-meta-row review-meta-row-compact" },
                renderReviewMetaItem("Pallet", formatPalletLabel(page.defaultPalletLabel), `page-${page.pageNumber}-pallet`),
                renderReviewMetaItem("Source", `${page.pageNumber}`, `page-${page.pageNumber}-source`),
                page.palletLp ? renderReviewMetaItem("LP", page.palletLp, `page-${page.pageNumber}-lp`) : null,
                renderReviewMetaItem("Rows", `${page.rows.length}`, `page-${page.pageNumber}-rows-inline`),
                renderReviewMetaItem(
                  "Method",
                  renderExtractionMethodPill(page.extractionMethod, `page-method-inline-${page.pageNumber}`),
                  `page-${page.pageNumber}-method-inline`
                ),
                page.ocrConfidence !== null && page.extractionMethod === "OCR"
                  ? renderReviewMetaItem(
                      "OCR",
                      renderOcrConfidencePill(page.ocrConfidence, page.extractionMethod, `page-ocr-inline-${page.pageNumber}`),
                      `page-${page.pageNumber}-ocr-inline`
                    )
                  : null
              )
            ),
            page.rows.length === 0
              ? h("p", { className: "muted-text simple-review-copy" }, "No parsed rows yet. Use Add Row to enter one manually.")
              : null,
            h(
              "div",
              { className: "page-pallet-groups" },
              groupPreviewRowsByPallet(page.rows, page.defaultPalletLabel).map((group) =>
                h(
                  "div",
                  { className: "page-pallet-group", key: `${page.pageNumber}-${group.palletKey}` },
                  h(
                    "div",
                    { className: "page-pallet-heading" },
                    h("h4", { className: "page-pallet-title" }, group.palletLabel),
                    group.palletLp ? h("div", { className: "page-pallet-reference" }, `LP ${group.palletLp}`) : null
                  ),
                  h(
                    "div",
                    { className: "preview-table-wrap" },
                    h(
                      "table",
                      { className: "preview-table" },
                      h(
                        "thead",
                        null,
                        h(
                          "tr",
                          null,
                          h("th", null, "Pallet"),
                          h("th", null, "Order"),
                          h("th", null, "Type"),
                          h("th", null, "Item"),
                          h("th", null, "Description"),
                          h("th", null, "CT"),
                          h("th", null, "PC"),
                          h("th", null, "SF"),
                          h("th", null, "Other"),
                          h("th", null, "Confidence"),
                          h("th", null, "")
                        )
                      ),
                      h(
                        "tbody",
                        null,
                        group.rows.map((row) =>
                          h(
                            "tr",
                            {
                              key: row.id,
                              className: row.confidence === "low" ? "preview-row-low-confidence" : ""
                            },
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input",
                                value: row.palletNumber,
                                onChange: (event) => onFieldChange(row.id, "palletNumber", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input",
                                value: row.orderNumber,
                                maxLength: 8,
                                onChange: (event) => onFieldChange(row.id, "orderNumber", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h(
                                "select",
                                {
                                  className: "table-input table-select",
                                  value: row.orderType,
                                  onChange: (event) => onFieldChange(row.id, "orderType", event.target.value)
                                },
                                h("option", { value: "" }, ""),
                                VALID_ORDER_TYPES.map((orderType) =>
                                  h("option", { key: orderType, value: orderType }, orderType)
                                )
                              )
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input",
                                value: row.itemNumber,
                                onChange: (event) => onFieldChange(row.id, "itemNumber", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input",
                                value: row.productDescription,
                                onChange: (event) => onFieldChange(row.id, "productDescription", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input table-number-input",
                                value: row.cartonsQty,
                                onChange: (event) => onFieldChange(row.id, "cartonsQty", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input table-number-input",
                                value: row.piecesQty,
                                onChange: (event) => onFieldChange(row.id, "piecesQty", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input table-number-input",
                                value: row.squareFeetQty,
                                onChange: (event) => onFieldChange(row.id, "squareFeetQty", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              null,
                              h("input", {
                                className: "table-input table-number-input",
                                value: row.otherQty,
                                onChange: (event) => onFieldChange(row.id, "otherQty", event.target.value)
                              })
                            ),
                            h(
                              "td",
                              { className: "preview-confidence-cell" },
                              h(
                                "div",
                                { className: "preview-confidence-stack" },
                                row.displayQty ? h("span", { className: "preview-meta-text" }, row.displayQty) : null,
                                renderConfidencePill(row.confidence, row.confidenceReason, `${row.id}-row-confidence`),
                                renderOcrConfidencePill(row.ocrConfidence, row.extractionMethod, `${row.id}-row-ocr`)
                              )
                            ),
                            h(
                              "td",
                              { className: "preview-table-action" },
                              h(
                                "button",
                                {
                                  className: "secondary-button secondary-button-muted preview-remove-button",
                                  type: "button",
                                  onClick: () => onDeleteRow(row.id)
                                },
                                "Remove"
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
            ),
            page.rawText
              ? h(
                  "details",
                  { className: "simple-review-details" },
                  h(
                    "summary",
                    { className: "simple-review-summary" },
                    page.extractionMethod === "OCR" ? "Show OCR text" : "Show extracted text"
                  ),
                  h("pre", { className: "debug-raw-text simple-review-raw-text" }, page.rawText)
                )
              : null
          )
        )
      )
    );
  }

  function App() {
    const [rows, setRows] = useState([]);
    const [hasData, setHasData] = useState(false);
    const [searchMode, setSearchMode] = useState("product");
    const [query, setQuery] = useState("");
    const [fileName, setFileName] = useState("");
    const [errorMessage, setErrorMessage] = useState("");
    const [uploadNotice, setUploadNotice] = useState("");
    const [pendingImport, setPendingImport] = useState(null);
    const [isParsingPdf, setIsParsingPdf] = useState(false);
    const [rawTextInput, setRawTextInput] = useState("");
    const [isRawTextMode, setIsRawTextMode] = useState(false);

    const shipDates = useMemo(() => {
      return Array.from(new Set(rows.map((row) => row.shipDate)))
        .filter(Boolean)
        .sort(compareShipDates);
    }, [rows]);

    const shipmentDate = shipDates[0] || "Not loaded";
    const results = useMemo(() => buildSearchResults(rows, searchMode, query), [rows, searchMode, query]);
    const showLandingPage = !hasData;
    const palletGroups = useMemo(() => groupRowsByPallet(rows), [rows]);

    const totalPallets = useMemo(() => {
      return new Set(rows.map((row) => `${row.shipDate}__${row.sourcePage ? `page-${row.sourcePage}` : row.palletNumber}`)).size;
    }, [rows]);

    const totalOrders = useMemo(() => {
      return new Set(rows.map((row) => row.orderDisplay)).size;
    }, [rows]);

    function loadSampleData() {
      try {
        const parsedRows = parseShipmentCsv(SAMPLE_DATA_CSV);
        setRows(parsedRows);
        setHasData(true);
        setQuery("");
        setFileName("sample-data.csv");
        setErrorMessage("");
        setUploadNotice("Tile sample loaded.");
        setPendingImport(null);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "Unable to load sample data.");
        setUploadNotice("");
      }
    }

    function clearLoadedData() {
      setRows([]);
      setHasData(false);
      setQuery("");
      setFileName("");
      setErrorMessage("");
      setUploadNotice("");
      setPendingImport(null);
      setIsParsingPdf(false);
      setRawTextInput("");
      setIsRawTextMode(false);
    }

    function updatePendingImportRow(rowId, fieldName, value) {
      setPendingImport((currentImport) => {
        if (!currentImport) {
          return currentImport;
        }

        return {
          ...currentImport,
          pages: currentImport.pages.map((page) => {
            const targetRow = page.rows.find((row) => row.id === rowId);
            if (!targetRow) {
              return page;
            }

            const nextPalletNumber = fieldName === "palletNumber" ? safeUpper(value) : "";

            return {
              ...page,
              defaultPalletLabel: fieldName === "palletNumber" ? nextPalletNumber || page.defaultPalletLabel : page.defaultPalletLabel,
              pageLabel: fieldName === "palletNumber" ? formatPalletLabel(nextPalletNumber || page.defaultPalletLabel) : page.pageLabel,
              rows: page.rows.map((row) => {
                const shouldUpdateRow = row.id === rowId || fieldName === "palletNumber";
                if (!shouldUpdateRow) {
                  return row;
                }

                const nextRow = {
                  ...row,
                  [fieldName]:
                    fieldName === "orderNumber"
                      ? digitsOnly(value).slice(0, 8)
                      : fieldName === "uom"
                        ? normalizeUom(value)
                        : fieldName === "palletNumber"
                          ? nextPalletNumber
                          : value
                };
                const nextQuantityBuckets = readQuantityBuckets(nextRow);
                const primaryQuantityPair = getPrimaryQuantityPair(nextQuantityBuckets);

                return applyPreviewReviewState({
                  ...nextRow,
                  ...nextQuantityBuckets,
                  quantity: safeText(primaryQuantityPair.quantity),
                  uom: primaryQuantityPair.uom === "OTHER" ? "" : primaryQuantityPair.uom,
                  displayQty: buildDisplayQty(nextQuantityBuckets)
                });
              })
            };
          })
        };
      });
    }

    function addPendingImportRow(pageNumber) {
      setPendingImport((currentImport) => {
        if (!currentImport) {
          return currentImport;
        }

        const targetPageNumber = pageNumber || (currentImport.pages[0] ? currentImport.pages[0].pageNumber : 0);

        return {
          ...currentImport,
          pages: currentImport.pages.map((page) =>
            page.pageNumber === targetPageNumber
              ? {
                  ...page,
                  rows: [...page.rows, createBlankPreviewRow(page.defaultPalletLabel, page.pageNumber)]
                }
              : page
          )
        };
      });
    }

    function deletePendingImportRow(rowId) {
      setPendingImport((currentImport) => {
        if (!currentImport) {
          return currentImport;
        }

        return {
          ...currentImport,
          pages: currentImport.pages.map((page) => ({
            ...page,
            rows: page.rows.filter((row) => row.id !== rowId)
          }))
        };
      });
    }

    function cancelPendingImport() {
      setPendingImport(null);
      setUploadNotice("");
      setErrorMessage("");
      setHasData(rows.length > 0);
    }

    function toggleRawTextMode() {
      setIsRawTextMode((currentValue) => !currentValue);
      setErrorMessage("");
      setUploadNotice("");
    }

    function clearRawTextTest() {
      setRawTextInput("");
      setPendingImport(null);
      setUploadNotice("");
      setErrorMessage("");
    }

    function runRawTextTest() {
      if (!normalizeText(rawTextInput)) {
        setPendingImport(null);
        setUploadNotice("");
        setErrorMessage("Paste extracted text from one PDF page before running the test.");
        return;
      }

      const parsedImport = parseRawTextPage(rawTextInput);
      const parsedRowCount = flattenPendingImportRows(parsedImport).length;
      const reviewRowCount = countRowsNeedingReview(flattenPendingImportRows(parsedImport));
      setPendingImport(parsedImport);
      setHasData(true);
      setErrorMessage("");
      setUploadNotice(
        parsedImport.ocrWarning
          ? `${parsedImport.ocrWarning} Review ${parsedRowCount} extracted rows.${reviewRowCount ? ` ${reviewRowCount} need review.` : ""}`
          : `Review ${parsedRowCount} extracted rows from raw text.${reviewRowCount ? ` ${reviewRowCount} need review.` : ""}`
      );
    }

    function savePendingImport() {
      if (!pendingImport) {
        return;
      }

      try {
        const saveResult = validatePreviewRows(flattenPendingImportRows(pendingImport), pendingImport.shipDate);
        setRows(saveResult.rows);
        setHasData(true);
        setQuery("");
        setFileName(pendingImport.sourceName);
        setErrorMessage("");
        setUploadNotice(
          saveResult.reviewCount > 0
            ? `Imported ${saveResult.rows.length} rows. ${saveResult.reviewCount} row${saveResult.reviewCount === 1 ? "" : "s"} need review.`
            : `Imported ${saveResult.rows.length} rows.`
        );
        setPendingImport(null);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "Unable to save parsed PDF rows.");
      }
    }

    function selectPallet(groupPalletNumber) {
      setSearchMode("pallet");
      setQuery(safeText(groupPalletNumber));
      setErrorMessage("");
      setUploadNotice("");
    }

    async function handleFileChange(event) {
      const inputElement = event.target;
      const file = inputElement.files && inputElement.files[0];
      if (!file) {
        return;
      }

      if (isPdfFile(file) || isImageFile(file)) {
        setErrorMessage("");
        setUploadNotice(isPdfFile(file) ? "Parsing PDF..." : "Running OCR on image...");
        setIsParsingPdf(true);

        try {
          const parsedImport = isPdfFile(file) ? await parseShipmentPdf(file, setUploadNotice) : await parseImageFile(file, setUploadNotice);
          setPendingImport(parsedImport);
          setHasData(true);
          const parsedRowCount = flattenPendingImportRows(parsedImport).length;
          const reviewRowCount = countRowsNeedingReview(flattenPendingImportRows(parsedImport));
          setUploadNotice(
            parsedImport.ocrWarning
              ? `${parsedImport.ocrWarning} Review ${parsedRowCount} extracted rows.${reviewRowCount ? ` ${reviewRowCount} need review.` : ""}`
              : parsedImport.ocrPagesCount > 0
                ? `OCR processed ${parsedImport.ocrPagesCount} page${parsedImport.ocrPagesCount === 1 ? "" : "s"}. Review ${parsedRowCount} extracted rows.${reviewRowCount ? ` ${reviewRowCount} need review.` : ""}`
                : `Review ${parsedRowCount} extracted rows.${reviewRowCount ? ` ${reviewRowCount} need review.` : ""}`
          );
        } catch (error) {
          setPendingImport(null);
          setUploadNotice("");
          setErrorMessage(error instanceof Error ? error.message : "Unable to import file.");
        } finally {
          setIsParsingPdf(false);
          inputElement.value = "";
        }

        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsedRows = parseShipmentCsv(String(reader.result || ""));
          setRows(parsedRows);
          setHasData(true);
          setQuery("");
          setFileName(file.name);
          setErrorMessage("");
          setUploadNotice("");
          setPendingImport(null);
        } catch (error) {
          setFileName(file.name);
          setUploadNotice("");
          setErrorMessage(error instanceof Error ? error.message : "Unable to parse CSV file.");
        }
        inputElement.value = "";
      };
      reader.onerror = () => {
        setUploadNotice("");
        setErrorMessage("Unable to read the selected file.");
        inputElement.value = "";
      };
      reader.readAsText(file);
    }

    const activeSearchMode = SEARCH_MODES.find((mode) => mode.id === searchMode) || SEARCH_MODES[0];

    return h(
      "div",
      { className: showLandingPage ? "app-shell landing-shell" : "app-shell" },
      h("input", {
        id: "csv-upload",
        className: "visually-hidden",
        type: "file",
        accept: ".csv,.pdf,.jpg,.jpeg,.png,.webp,.bmp,.gif,.heic,.heif,text/csv,application/pdf,image/*",
        onChange: handleFileChange
      }),
      showLandingPage
        ? h(
            React.Fragment,
            null,
            h(LandingPage, {
              isParsingPdf,
              onClear: clearLoadedData
            }),
            errorMessage || uploadNotice
              ? h(
                  "section",
                  {
                    className: errorMessage ? "message-banner error" : "message-banner"
                  },
                  h("p", { className: "muted-text" }, errorMessage || uploadNotice)
                )
              : null
          )
        : h(
            React.Fragment,
            null,
            h(
              "header",
              { className: "hero" },
              h("h1", { className: "hero-title" }, "Dalton's Tile Search")
            ),
            h(
              "main",
              { className: "workspace-card" },
              h(
                "section",
                { className: "controls-panel" },
                h(
                  "div",
                  { className: "toolbar-row" },
                  h(
                    "label",
                    { className: "upload-button", htmlFor: "csv-upload" },
                    isParsingPdf ? "Processing..." : fileName ? `Replace ${fileName}` : "Choose CSV, PDF, or Image"
                  ),
                  h(
                    "div",
                    { className: "action-row" },
                    h(
                      "button",
                      {
                        className: "secondary-button secondary-button-muted",
                        type: "button",
                        disabled: rows.length === 0 && !fileName && !uploadNotice && !errorMessage,
                        onClick: clearLoadedData
                      },
                      "Clear"
                    )
                  )
                ),
                h(
                  "div",
                  { className: "mode-switch" },
                  SEARCH_MODES.map((mode) =>
                    h(
                      "button",
                      {
                        key: mode.id,
                        type: "button",
                        className: mode.id === searchMode ? "mode-button active" : "mode-button",
                        onClick: () => setSearchMode(mode.id)
                      },
                      mode.label
                    )
                  )
                ),
                h(
                  "div",
                  { className: "search-row" },
                  h("input", {
                    className: "search-input",
                    type: "search",
                    value: query,
                    placeholder: activeSearchMode.placeholder,
                    onChange: (event) => setQuery(event.target.value)
                  })
                ),
                fileName || rows.length > 0
                  ? h(
                      "div",
                      { className: "status-row" },
                      fileName ? h("span", { className: "summary-pill" }, fileName) : null,
                      rows.length > 0 ? h("span", { className: "summary-pill" }, shipmentDate) : null,
                      rows.length > 0 ? h("span", { className: "summary-pill" }, `${totalPallets} pallets`) : null,
                      rows.length > 0 ? h("span", { className: "summary-pill" }, `${totalOrders} orders`) : null
                    )
                  : null
              ),
              errorMessage || uploadNotice
                ? h(
                    "section",
                    {
                      className: errorMessage ? "message-banner error" : "message-banner"
                    },
                    h("p", { className: "muted-text" }, errorMessage || uploadNotice)
                  )
                : null,
              pendingImport
                ? h(ImportPreview, {
                    importData: pendingImport,
                    onAddRow: addPendingImportRow,
                    onCancel: cancelPendingImport,
                    onDeleteRow: deletePendingImportRow,
                    onFieldChange: updatePendingImportRow,
                    onSave: savePendingImport
                  })
                : rows.length > 0
                  ? h(
                      "section",
                      { className: "manual-pallet-section" },
                      h(
                        "div",
                        { className: "manual-pallet-header" },
                        h("h2", { className: "results-title" }, "Pallets"),
                        h("p", { className: "muted-text manual-pallet-copy" }, "Tap a pallet to search it.")
                      ),
                      h(
                        "div",
                        { className: "manual-pallet-grid" },
                        palletGroups.map((group) =>
                          h(PalletBrowserCard, {
                            key: group.key,
                            group,
                            onSelect: selectPallet
                          })
                        )
                      )
                    )
                  : null,
              pendingImport
                ? null
                : !safeText(query)
                  ? h(
                      GuidanceState,
                      {
                        title: "Enter a search"
                      }
                    )
                  : h(
                      "section",
                      { className: "results-section" },
                      h(
                        "div",
                        { className: "results-header" },
                        h("h2", { className: "results-title" }, "Results"),
                        h(
                          "div",
                          { className: "results-stats" },
                          h("span", { className: "summary-pill" }, `${results.palletCount} pallets`),
                          h("span", { className: "summary-pill" }, `${results.lineCount} lines`)
                        )
                      ),
                      results.groups.length === 0
                        ? h(
                            GuidanceState,
                            {
                              title: "No matches found"
                            }
                          )
                        : h(
                            "div",
                            { className: "results-grid" },
                            results.groups.map((group, index) =>
                            h(ResultCard, {
                              key: group.key,
                              group,
                              index,
                              mode: searchMode,
                              query
                            })
                          )
                          )
                    )
            )
          )
    );
  }

  const root = ReactDOM.createRoot(document.getElementById("root"));
  root.render(h(App));
})();
