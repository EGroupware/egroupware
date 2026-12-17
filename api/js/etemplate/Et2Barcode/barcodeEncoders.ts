/**
 * EGroupware eTemplate2 - barcode encoders
 *
 * Turns a text into the modules (bars and spaces, or the cells of a matrix) of a barcode.
 * Ported from the BarCode Coder Library (BCC Library) 2.0 by DEMONTE Jean-Baptiste and
 * HOUREZ Jonathan, http://barcode-coder.com/, dual licensed under CeCILL V2 and the GPL.
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

/**
 * The barcode types encodeBarcode() knows
 */
export type BarcodeType = "codabar" | "code11" | "code39" | "code93" | "code128" | "ean8" | "ean13" | "upc" |
	"std25" | "int25" | "msi" | "datamatrix";

/**
 * An encoded barcode
 */
export interface EncodedBarcode
{
	/**
	 * Rows of modules, "1" is a bar (or dark cell), "0" a space. A linear barcode has a single row.
	 */
	rows : string[];
	/**
	 * Human readable text, with the check digit where the type adds one
	 */
	text : string;
	/**
	 * Is it a two-dimensional (matrix) barcode
	 */
	twoDimensional : boolean;
}

/**
 * Other names of the types
 */
const TYPE_ALIASES : Record<string, BarcodeType> = {
	codebar: "codabar"
};

/**
 * Number of empty modules a linear barcode gets on either side, so a scanner finds its start and end
 */
const QUIET_ZONE = "0".repeat(10);

/**
 * Integer value of a digit, 0 for anything else
 */
function digit(_char : string) : number
{
	const value = parseInt(_char, 10);
	return isNaN(value) ? 0 : value;
}

function isDigit(_char : string) : boolean
{
	return _char >= "0" && _char <= "9" && _char.length == 1;
}

/**
 * Modulo 10 check digit with weights 3 and 1, from the right, as EAN and 2 of 5 use it
 */
function mod10Weight3(_code : string) : string
{
	let sum = 0, odd = true;
	for(let i = _code.length - 1; i >= 0; i--)
	{
		sum += (odd ? 3 : 1) * digit(_code.charAt(i));
		odd = !odd;
	}
	return ((10 - sum % 10) % 10).toString();
}

/**
 * Standard (industrial) and interleaved 2 of 5, numeric only, with a check digit
 */
const i25 = {
	encoding: ["NNWWN", "WNNNW", "NWNNW", "WWNNN", "NNWNW", "WNWNN", "NWWNN", "NNNWW", "WNNWN", "NWNWN"],

	/**
	 * Code with its check digit, or "" if it is not numeric
	 */
	compute(_code : string, _type : "std25" | "int25") : string
	{
		if(!/^\d+$/.test(_code))
		{
			return "";
		}
		// interleaved encodes pairs of digits: code and check digit together need an even length
		if(_type == "int25" && _code.length % 2 == 0)
		{
			_code = "0" + _code;
		}
		return _code + mod10Weight3(_code);
	},

	modules(_code : string, _type : "std25" | "int25") : string
	{
		let result = "";
		if(_type == "int25")
		{
			result += "1010";
			for(let i = 0; i < _code.length / 2; i++)
			{
				const bars = this.encoding[digit(_code.charAt(2 * i))];
				const spaces = this.encoding[digit(_code.charAt(2 * i + 1))];
				for(let j = 0; j < 5; j++)
				{
					result += bars.charAt(j) == "W" ? "11" : "1";
					result += spaces.charAt(j) == "W" ? "00" : "0";
				}
			}
			result += "1101";
		}
		else
		{
			// all information is in the bars, the spaces only separate them
			result += "11011010";
			for(const char of _code)
			{
				for(const width of this.encoding[digit(char)])
				{
					result += (width == "W" ? "111" : "1") + "0";
				}
			}
			result += "11010110";
		}
		return result;
	}
};

/**
 * EAN 8, EAN 13 and UPC-A, numeric only, with a check digit
 */
const ean = {
	encoding: [
		["0001101", "0100111", "1110010"],
		["0011001", "0110011", "1100110"],
		["0010011", "0011011", "1101100"],
		["0111101", "0100001", "1000010"],
		["0100011", "0011101", "1011100"],
		["0110001", "0111001", "1001110"],
		["0101111", "0000101", "1010000"],
		["0111011", "0010001", "1000100"],
		["0110111", "0001001", "1001000"],
		["0001011", "0010111", "1110100"]
	],
	// EAN 13: the first digit picks the encoding of the left half
	first: ["000000", "001011", "001101", "001110", "010011", "011001", "011100", "010101", "010110", "011010"],

	/**
	 * Code with its check digit, or "" if the code is too short or not numeric
	 *
	 * Characters beyond the length of the type (7 for EAN 8, 12 for EAN 13) are ignored.
	 */
	compute(_code : string, _type : "ean8" | "ean13") : string
	{
		const length = _type == "ean8" ? 7 : 12;
		_code = _code.substring(0, length);
		if(_code.length != length || !/^\d+$/.test(_code))
		{
			return "";
		}
		return _code + mod10Weight3(_code);
	},

	modules(_code : string, _type : "ean8" | "ean13") : string
	{
		let result = "101";
		if(_type == "ean8")
		{
			for(let i = 0; i < 4; i++)
			{
				result += this.encoding[digit(_code.charAt(i))][0];
			}
			result += "01010";
			for(let i = 4; i < 8; i++)
			{
				result += this.encoding[digit(_code.charAt(i))][2];
			}
		}
		else
		{
			const sequence = this.first[digit(_code.charAt(0))];
			for(let i = 1; i < 7; i++)
			{
				result += this.encoding[digit(_code.charAt(i))][digit(sequence.charAt(i - 1))];
			}
			result += "01010";
			for(let i = 7; i < 13; i++)
			{
				result += this.encoding[digit(_code.charAt(i))][2];
			}
		}
		return result + "101";
	}
};

/**
 * MSI, numeric only, with a modulo 10 check digit
 */
const msi = {
	encoding: ["100100100100", "100100100110", "100100110100", "100100110110", "100110100100",
		"100110100110", "100110110100", "100110110110", "110100100100", "110100100110"],

	/**
	 * Code with its check digit, or "" if it is not numeric
	 */
	compute(_code : string) : string
	{
		if(!/^\d+$/.test(_code))
		{
			return "";
		}
		// digits at odd positions from the right make a number, which is doubled
		let toPart1 = _code.length % 2 == 1;
		let n1 = "", sum = 0;
		for(const char of _code)
		{
			if(toPart1)
			{
				n1 += char;
			}
			else
			{
				sum += digit(char);
			}
			toPart1 = !toPart1;
		}
		for(const char of (2 * parseInt(n1 || "0", 10)).toString())
		{
			sum += digit(char);
		}
		return _code + ((10 - sum % 10) % 10).toString();
	},

	modules(_code : string) : string
	{
		let result = "110";
		for(const char of _code)
		{
			result += this.encoding[digit(char)];
		}
		return result + "1001";
	}
};

/**
 * Code 11: digits and "-", with one check character (two from 10 characters on)
 */
const code11 = {
	table: "0123456789-",
	encoding: ["101011", "1101011", "1001011", "1100101", "1011011", "1101101", "1001101", "1010011",
		"1101001", "110101", "101101"],

	modules(_code : string) : string
	{
		const gap = "0";
		let result = "1011001" + gap;
		for(const char of _code)
		{
			const index = this.table.indexOf(char);
			if(index < 0)
			{
				return "";
			}
			result += this.encoding[index] + gap;
		}

		let weightC = 0, sumC = 0, weightK = 1, sumK = 0;
		for(let i = _code.length - 1; i >= 0; i--)
		{
			weightC = weightC == 10 ? 1 : weightC + 1;
			weightK = weightK == 10 ? 1 : weightK + 1;
			const index = this.table.indexOf(_code.charAt(i));
			sumC += weightC * index;
			sumK += weightK * index;
		}
		const c = sumC % 11;
		result += this.encoding[c] + gap;
		if(_code.length >= 10)
		{
			result += this.encoding[(sumK + c) % 11] + gap;
		}
		return result + "1011001";
	}
};

/**
 * Code 39: upper case letters, digits and "-. $/+%", lower case is turned into upper case
 */
const code39 = {
	table: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*",
	encoding: ["101001101101", "110100101011", "101100101011", "110110010101", "101001101011", "110100110101",
		"101100110101", "101001011011", "110100101101", "101100101101", "110101001011", "101101001011",
		"110110100101", "101011001011", "110101100101", "101101100101", "101010011011", "110101001101",
		"101101001101", "101011001101", "110101010011", "101101010011", "110110101001", "101011010011",
		"110101101001", "101101101001", "101010110011", "110101011001", "101101011001", "101011011001",
		"110010101011", "100110101011", "110011010101", "100101101011", "110010110101", "100110110101",
		"100101011011", "110010101101", "100110101101", "100100100101", "100100101001", "100101001001",
		"101001001001", "100101101101"],

	modules(_code : string) : string
	{
		// "*" is the start and stop character
		if(_code.indexOf("*") >= 0)
		{
			return "";
		}
		const chars = ("*" + _code + "*").toUpperCase();
		const result = [];
		for(const char of chars)
		{
			const index = this.table.indexOf(char);
			if(index < 0)
			{
				return "";
			}
			result.push(this.encoding[index]);
		}
		return result.join("0");
	}
};

/**
 * Code 93: same characters as code 39, with two check characters
 */
const code93 = {
	// "_" stands for the shift characters ($), (%), (/) and (+), which are not encoded from a text
	table: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%____*",
	encoding: ["100010100", "101001000", "101000100", "101000010", "100101000", "100100100", "100100010",
		"101010000", "100010010", "100001010", "110101000", "110100100", "110100010", "110010100", "110010010",
		"110001010", "101101000", "101100100", "101100010", "100110100", "100011010", "101011000", "101001100",
		"101000110", "100101100", "100010110", "110110100", "110110010", "110101100", "110100110", "110010110",
		"110011010", "101101100", "101100110", "100110110", "100111010", "100101110", "111010100", "111010010",
		"111001010", "101101110", "101110110", "110101110", "100100110", "111011010", "111010110", "100110010",
		"101011110"],

	modules(_code : string) : string
	{
		if(_code.indexOf("*") >= 0)
		{
			return "";
		}
		const chars = _code.toUpperCase();
		let result = this.encoding[47];
		for(const char of chars)
		{
			const index = this.table.indexOf(char);
			if(char == "_" || index < 0)
			{
				return "";
			}
			result += this.encoding[index];
		}

		let weightC = 0, sumC = 0, weightK = 1, sumK = 0;
		for(let i = chars.length - 1; i >= 0; i--)
		{
			weightC = weightC == 20 ? 1 : weightC + 1;
			weightK = weightK == 15 ? 1 : weightK + 1;
			const index = this.table.indexOf(chars.charAt(i));
			sumC += weightC * index;
			sumK += weightK * index;
		}
		const c = sumC % 47;
		result += this.encoding[c] + this.encoding[(sumK + c) % 47];

		// stop character and termination bar
		return result + this.encoding[47] + "1";
	}
};

/**
 * Code 128: printable ASCII, runs of digits are packed in pairs (code set C)
 */
const code128 = {
	tableB: " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
	encoding: ["11011001100", "11001101100", "11001100110", "10010011000", "10010001100", "10001001100",
		"10011001000", "10011000100", "10001100100", "11001001000", "11001000100", "11000100100", "10110011100",
		"10011011100", "10011001110", "10111001100", "10011101100", "10011100110", "11001110010", "11001011100",
		"11001001110", "11011100100", "11001110100", "11101101110", "11101001100", "11100101100", "11100100110",
		"11101100100", "11100110100", "11100110010", "11011011000", "11011000110", "11000110110", "10100011000",
		"10001011000", "10001000110", "10110001000", "10001101000", "10001100010", "11010001000", "11000101000",
		"11000100010", "10110111000", "10110001110", "10001101110", "10111011000", "10111000110", "10001110110",
		"11101110110", "11010001110", "11000101110", "11011101000", "11011100010", "11011101110", "11101011000",
		"11101000110", "11100010110", "11101101000", "11101100010", "11100011010", "11101111010", "11001000010",
		"11110001010", "10100110000", "10100001100", "10010110000", "10010000110", "10000101100", "10000100110",
		"10110010000", "10110000100", "10011010000", "10011000010", "10000110100", "10000110010", "11000010010",
		"11001010000", "11110111010", "11000010100", "10001111010", "10100111100", "10010111100", "10010011110",
		"10111100100", "10011110100", "10011110010", "11110100100", "11110010100", "11110010010", "11011011110",
		"11011110110", "11110110110", "10101111000", "10100011110", "10001011110", "10111101000", "10111100010",
		"11110101000", "11110100010", "10111011110", "10111101110", "11101011110", "11110101110", "11010000100",
		"11010010000", "11010011100", "11000111010"],

	modules(_code : string) : string
	{
		for(const char of _code)
		{
			if(this.tableB.indexOf(char) < 0)
			{
				return "";
			}
		}

		// start in code set C only when the code starts with enough digits
		let tableC = _code.length > 1;
		for(let i = 0; i < 3 && i < _code.length; i++)
		{
			tableC = tableC && isDigit(_code.charAt(i));
		}

		let sum = tableC ? 105 : 104;
		let weight = 0;
		const symbols = [sum];

		const add = (_value : number) =>
		{
			symbols.push(_value);
			sum += ++weight * _value;
		};

		let i = 0;
		while(i < _code.length)
		{
			if(!tableC)
			{
				let j = 0;
				while(i + j < _code.length && isDigit(_code.charAt(i + j)))
				{
					j++;
				}
				// switch to code set C for 6 digits, or 4 at the end
				tableC = j > 5 || (i + j == _code.length && j > 3);
				if(tableC)
				{
					add(99);
				}
			}
			else if(!isDigit(_code.charAt(i)) || !isDigit(_code.charAt(i + 1)))
			{
				// code set C needs two digits
				tableC = false;
				add(100);
			}

			if(tableC)
			{
				add(digit(_code.charAt(i)) * 10 + digit(_code.charAt(i + 1)));
				i += 2;
			}
			else
			{
				add(this.tableB.indexOf(_code.charAt(i)));
				i += 1;
			}
		}
		symbols.push(sum % 103, 106);

		// termination bar
		return symbols.map(symbol => this.encoding[symbol]).join("") + "11";
	}
};

/**
 * Codabar: digits and "-$:/.+", start and stop character "A"
 */
const codabar = {
	table: "0123456789-$:/.+",
	encoding: ["101010011", "101011001", "101001011", "110010101", "101101001", "110101001", "100101011",
		"100101101", "100110101", "110100101", "101001101", "101100101", "1101011011", "1101101011",
		"1101101101", "1011011011", "1011001001", "1010010011", "1001001011", "1010011001"],

	modules(_code : string) : string
	{
		const result = [this.encoding[16]];
		for(const char of _code)
		{
			const index = this.table.indexOf(char);
			if(index < 0)
			{
				return "";
			}
			result.push(this.encoding[index]);
		}
		result.push(this.encoding[16]);
		return result.join("0");
	}
};

/**
 * Data Matrix (ECC 200) in ASCII mode, square or rectangular
 */
const datamatrix = {
	// 24 square sizes, then 6 rectangular ones
	lengthRows: [10, 12, 14, 16, 18, 20, 22, 24, 26, 32, 36, 40, 44, 48, 52, 64, 72, 80, 88, 96, 104, 120, 132, 144,
		8, 8, 12, 12, 16, 16],
	lengthCols: [10, 12, 14, 16, 18, 20, 22, 24, 26, 32, 36, 40, 44, 48, 52, 64, 72, 80, 88, 96, 104, 120, 132, 144,
		18, 32, 26, 36, 36, 48],
	dataCWCount: [3, 5, 8, 12, 18, 22, 30, 36, 44, 62, 86, 114, 144, 174, 204, 280, 368, 456, 576, 696, 816, 1050,
		1304, 1558, 5, 10, 16, 22, 32, 49],
	solomonCWCount: [5, 7, 10, 12, 14, 18, 20, 24, 28, 36, 42, 48, 56, 68, 84, 112, 144, 192, 224, 272, 336, 408,
		496, 620, 7, 11, 14, 18, 24, 28],
	dataRegionRows: [8, 10, 12, 14, 16, 18, 20, 22, 24, 14, 16, 18, 20, 22, 24, 14, 16, 18, 20, 22, 24, 18, 20, 22,
		6, 6, 10, 10, 14, 14],
	dataRegionCols: [8, 10, 12, 14, 16, 18, 20, 22, 24, 14, 16, 18, 20, 22, 24, 14, 16, 18, 20, 22, 24, 18, 20, 22,
		16, 14, 24, 16, 16, 22],
	regionRows: [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 6, 6, 6, 1, 1, 1, 1, 1, 1],
	regionCols: [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 6, 6, 6, 1, 2, 1, 2, 2, 2],
	interleavedBlocks: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 4, 4, 4, 4, 6, 6, 8, 8, 1, 1, 1, 1, 1, 1],

	// log and antilog tables of the Galois field GF(2^8)
	logTab: [-255, 255, 1, 240, 2, 225, 241, 53, 3, 38, 226, 133, 242, 43, 54, 210, 4, 195, 39, 114, 227, 106, 134,
		28, 243, 140, 44, 23, 55, 118, 211, 234, 5, 219, 196, 96, 40, 222, 115, 103, 228, 78, 107, 125, 135, 8, 29,
		162, 244, 186, 141, 180, 45, 99, 24, 49, 56, 13, 119, 153, 212, 199, 235, 91, 6, 76, 220, 217, 197, 11, 97,
		184, 41, 36, 223, 253, 116, 138, 104, 193, 229, 86, 79, 171, 108, 165, 126, 145, 136, 34, 9, 74, 30, 32,
		163, 84, 245, 173, 187, 204, 142, 81, 181, 190, 46, 88, 100, 159, 25, 231, 50, 207, 57, 147, 14, 67, 120,
		128, 154, 248, 213, 167, 200, 63, 236, 110, 92, 176, 7, 161, 77, 124, 221, 102, 218, 95, 198, 90, 12, 152,
		98, 48, 185, 179, 42, 209, 37, 132, 224, 52, 254, 239, 117, 233, 139, 22, 105, 27, 194, 113, 230, 206, 87,
		158, 80, 189, 172, 203, 109, 175, 166, 62, 127, 247, 146, 66, 137, 192, 35, 252, 10, 183, 75, 216, 31, 83,
		33, 73, 164, 144, 85, 170, 246, 65, 174, 61, 188, 202, 205, 157, 143, 169, 82, 72, 182, 215, 191, 251, 47,
		178, 89, 151, 101, 94, 160, 123, 26, 112, 232, 21, 51, 238, 208, 131, 58, 69, 148, 18, 15, 16, 68, 17, 121,
		149, 129, 19, 155, 59, 249, 70, 214, 250, 168, 71, 201, 156, 64, 60, 237, 130, 111, 20, 93, 122, 177, 150],
	aLogTab: [1, 2, 4, 8, 16, 32, 64, 128, 45, 90, 180, 69, 138, 57, 114, 228, 229, 231, 227, 235, 251, 219, 155,
		27, 54, 108, 216, 157, 23, 46, 92, 184, 93, 186, 89, 178, 73, 146, 9, 18, 36, 72, 144, 13, 26, 52, 104, 208,
		141, 55, 110, 220, 149, 7, 14, 28, 56, 112, 224, 237, 247, 195, 171, 123, 246, 193, 175, 115, 230, 225, 239,
		243, 203, 187, 91, 182, 65, 130, 41, 82, 164, 101, 202, 185, 95, 190, 81, 162, 105, 210, 137, 63, 126, 252,
		213, 135, 35, 70, 140, 53, 106, 212, 133, 39, 78, 156, 21, 42, 84, 168, 125, 250, 217, 159, 19, 38, 76, 152,
		29, 58, 116, 232, 253, 215, 131, 43, 86, 172, 117, 234, 249, 223, 147, 11, 22, 44, 88, 176, 77, 154, 25, 50,
		100, 200, 189, 87, 174, 113, 226, 233, 255, 211, 139, 59, 118, 236, 245, 199, 163, 107, 214, 129, 47, 94,
		188, 85, 170, 121, 242, 201, 191, 83, 166, 97, 194, 169, 127, 254, 209, 143, 51, 102, 204, 181, 71, 142, 49,
		98, 196, 165, 103, 206, 177, 79, 158, 17, 34, 68, 136, 61, 122, 244, 197, 167, 99, 198, 161, 111, 222, 145,
		15, 30, 60, 120, 240, 205, 183, 67, 134, 33, 66, 132, 37, 74, 148, 5, 10, 20, 40, 80, 160, 109, 218, 153, 31,
		62, 124, 248, 221, 151, 3, 6, 12, 24, 48, 96, 192, 173, 119, 238, 241, 207, 179, 75, 150, 1],

	/**
	 * a * b in GF(2^8)
	 */
	multiply(_a : number, _b : number) : number
	{
		if(!_a || !_b)
		{
			return 0;
		}
		return this.aLogTab[(this.logTab[_a] + this.logTab[_b]) % 255];
	},

	/**
	 * a * 2^b in GF(2^8)
	 */
	double(_a : number, _b : number) : number
	{
		if(!_a)
		{
			return 0;
		}
		if(!_b)
		{
			return _a;
		}
		return this.aLogTab[(this.logTab[_a] + _b) % 255];
	},

	/**
	 * Index of the smallest symbol size holding the codewords, -1 if none does
	 *
	 * The largest size, 144x144, is not used: its error correction blocks differ in length, which
	 * the interleaving here does not handle. 132x132 holds up to 1304 codewords.
	 */
	selectIndex(_count : number, _rectangular : boolean) : number
	{
		const max = _rectangular ? 49 : 1304;
		if(_count < 1 || _count > max)
		{
			return -1;
		}
		let n = _rectangular ? 24 : 0;
		while(this.dataCWCount[n] < _count)
		{
			n++;
		}
		return n;
	},

	/**
	 * Codewords of the text in ASCII mode: pairs of digits share a codeword, characters above 127
	 * (ISO 8859-1) get an upper shift. Characters outside ISO 8859-1 become "?".
	 */
	encodeASCII(_text : string) : number[]
	{
		const codewords = [];
		for(let i = 0; i < _text.length; i++)
		{
			let c = _text.charCodeAt(i);
			if(c > 255)
			{
				c = "?".charCodeAt(0);
			}
			if(c > 127)
			{
				codewords.push(235, c - 127);
			}
			else if(isDigit(_text.charAt(i)) && isDigit(_text.charAt(i + 1)))
			{
				codewords.push(digit(_text.charAt(i)) * 10 + digit(_text.charAt(i + 1)) + 130);
				i++;
			}
			else
			{
				codewords.push(c + 1);
			}
		}
		return codewords;
	},

	/**
	 * Fill the unused data codewords with padding
	 */
	addPadding(_codewords : number[], _from : number, _to : number)
	{
		if(_from >= _to)
		{
			return;
		}
		_codewords[_from] = 129;
		for(let i = _from + 1; i < _to; i++)
		{
			const r = ((149 * (i + 1)) % 253) + 1;
			_codewords[i] = (129 + r) % 254;
		}
	},

	/**
	 * Coefficients of the Reed-Solomon generator polynomial
	 */
	solomonFactors(_count : number) : number[]
	{
		const g = new Array(_count + 1).fill(1);
		for(let i = 1; i <= _count; i++)
		{
			for(let j = i - 1; j >= 0; j--)
			{
				g[j] = this.double(g[j], i);
				if(j > 0)
				{
					g[j] = g[j] ^ g[j - 1];
				}
			}
		}
		return g;
	},

	/**
	 * Append the Reed-Solomon error correction codewords, interleaved over the blocks
	 */
	addReedSolomon(_solomonCount : number, _factors : number[], _dataCount : number, _codewords : number[], _blocks : number)
	{
		const errorBlocks = _solomonCount / _blocks;
		const correction = [];
		for(let k = 0; k < _blocks; k++)
		{
			for(let i = 0; i < errorBlocks; i++)
			{
				correction[i] = 0;
			}
			for(let i = k; i < _dataCount; i += _blocks)
			{
				const temp = _codewords[i] ^ correction[errorBlocks - 1];
				for(let j = errorBlocks - 1; j >= 0; j--)
				{
					correction[j] = temp ? this.multiply(temp, _factors[j]) : 0;
					if(j > 0)
					{
						correction[j] = correction[j - 1] ^ correction[j];
					}
				}
			}
			let j = _dataCount + k;
			for(let i = errorBlocks - 1; i >= 0; i--)
			{
				_codewords[j] = correction[i];
				j += _blocks;
			}
		}
	},

	/**
	 * The 8 bits of a codeword, most significant first
	 */
	bits(_value : number) : number[]
	{
		const bits = [];
		for(let i = 0; i < 8; i++)
		{
			bits.push(_value & (128 >> i) ? 1 : 0);
		}
		return bits;
	},

	/**
	 * Place the codewords' bits in the data area, in the diagonal zig-zag of the specification
	 */
	place(_rows : number, _cols : number, _bits : number[][], _matrix : number[][], _assigned : number[][])
	{
		let chr = 0, row = 4, col = 0;
		do
		{
			// corner cases
			if(row == _rows && col == 0)
			{
				this.corner(_matrix, _assigned, _bits[chr++], _rows, _cols, [
					[_rows - 1, 0], [_rows - 1, 1], [_rows - 1, 2], [0, _cols - 2],
					[0, _cols - 1], [1, _cols - 1], [2, _cols - 1], [3, _cols - 1]]);
			}
			else if(row == _rows - 2 && col == 0 && _cols % 4 != 0)
			{
				this.corner(_matrix, _assigned, _bits[chr++], _rows, _cols, [
					[_rows - 3, 0], [_rows - 2, 0], [_rows - 1, 0], [0, _cols - 4],
					[0, _cols - 3], [0, _cols - 2], [0, _cols - 1], [1, _cols - 1]]);
			}
			else if(row == _rows - 2 && col == 0 && _cols % 8 == 4)
			{
				this.corner(_matrix, _assigned, _bits[chr++], _rows, _cols, [
					[_rows - 3, 0], [_rows - 2, 0], [_rows - 1, 0], [0, _cols - 2],
					[0, _cols - 1], [1, _cols - 1], [2, _cols - 1], [3, _cols - 1]]);
			}
			else if(row == _rows + 4 && col == 2 && _cols % 8 == 0)
			{
				this.corner(_matrix, _assigned, _bits[chr++], _rows, _cols, [
					[_rows - 1, 0], [_rows - 1, _cols - 1], [0, _cols - 3], [0, _cols - 2],
					[0, _cols - 1], [1, _cols - 3], [1, _cols - 2], [1, _cols - 1]]);
			}

			// up and right
			do
			{
				if(row < _rows && col >= 0 && _assigned[row][col] != 1)
				{
					this.utah(_matrix, _assigned, _bits[chr++], row, col, _rows, _cols);
				}
				row -= 2;
				col += 2;
			}
			while(row >= 0 && col < _cols);
			row += 1;
			col += 3;

			// down and left
			do
			{
				if(row >= 0 && col < _cols && _assigned[row][col] != 1)
				{
					this.utah(_matrix, _assigned, _bits[chr++], row, col, _rows, _cols);
				}
				row += 2;
				col -= 2;
			}
			while(row < _rows && col >= 0);
			row += 3;
			col += 1;
		}
		while(row < _rows || col < _cols);
	},

	/**
	 * Place a codeword in the standard ("utah") shape around row, col
	 */
	utah(_matrix : number[][], _assigned : number[][], _bits : number[], _row : number, _col : number, _rows : number, _cols : number)
	{
		const positions = [[_row - 2, _col - 2], [_row - 2, _col - 1], [_row - 1, _col - 2], [_row - 1, _col - 1],
			[_row - 1, _col], [_row, _col - 2], [_row, _col - 1], [_row, _col]];
		positions.forEach(([row, col], i) => this.placeBit(_matrix, _assigned, _bits[i], row, col, _rows, _cols));
	},

	/**
	 * Place a codeword in one of the corner shapes
	 */
	corner(_matrix : number[][], _assigned : number[][], _bits : number[], _rows : number, _cols : number, _positions : number[][])
	{
		_positions.forEach(([row, col], i) => this.placeBit(_matrix, _assigned, _bits[i], row, col, _rows, _cols));
	},

	/**
	 * Place a bit, wrapping positions outside the data area around
	 */
	placeBit(_matrix : number[][], _assigned : number[][], _bit : number, _row : number, _col : number, _rows : number, _cols : number)
	{
		if(_row < 0)
		{
			_row += _rows;
			_col += 4 - ((_rows + 4) % 8);
		}
		if(_col < 0)
		{
			_col += _cols;
			_row += 4 - ((_cols + 4) % 8);
		}
		if(_assigned[_row][_col] != 1)
		{
			_matrix[_row][_col] = _bit;
			_assigned[_row][_col] = 1;
		}
	},

	/**
	 * Split the data area into its regions, add each region's finder pattern (solid left and
	 * bottom edges, alternating top and right edges) and a quiet zone of one module around all
	 */
	addFinderPattern(_matrix : number[][], _regionRows : number, _regionCols : number, _cwRows : number, _cwCols : number) : number[][]
	{
		const totalRows = (_cwRows + 2) * _regionRows;
		const totalCols = (_cwCols + 2) * _regionCols;

		const result = [new Array(totalCols + 2).fill(0)];
		for(let i = 0; i < totalRows; i++)
		{
			const line = [0];
			for(let j = 0; j < totalCols; j++)
			{
				const rowInRegion = i % (_cwRows + 2);
				const colInRegion = j % (_cwCols + 2);
				if(rowInRegion == 0)
				{
					line.push(j % 2 == 0 ? 1 : 0);
				}
				else if(rowInRegion == _cwRows + 1)
				{
					line.push(1);
				}
				else if(colInRegion == _cwCols + 1)
				{
					line.push(i % 2 == 0 ? 0 : 1);
				}
				else if(colInRegion == 0)
				{
					line.push(1);
				}
				else
				{
					line.push(_matrix[i - 1 - 2 * Math.floor(i / (_cwRows + 2))][j - 1 - 2 * Math.floor(j / (_cwCols + 2))] ?? 0);
				}
			}
			line.push(0);
			result.push(line);
		}
		result.push(new Array(totalCols + 2).fill(0));
		return result;
	},

	/**
	 * Rows of the symbol, "" if the text is too long
	 */
	modules(_text : string, _rectangular : boolean) : string[]
	{
		const codewords = this.encodeASCII(_text);
		const index = this.selectIndex(codewords.length, _rectangular);
		if(index < 0)
		{
			return [];
		}
		const dataCount = this.dataCWCount[index];
		const solomonCount = this.solomonCWCount[index];
		const regionRows = this.regionRows[index];
		const regionCols = this.regionCols[index];
		const rows = this.lengthRows[index] - 2 * regionRows;
		const cols = this.lengthCols[index] - 2 * regionCols;
		const blocks = this.interleavedBlocks[index];

		this.addPadding(codewords, codewords.length, dataCount);
		this.addReedSolomon(solomonCount, this.solomonFactors(solomonCount / blocks), dataCount, codewords, blocks);

		const bits = codewords.map(codeword => this.bits(codeword));
		const matrix = Array.from({length: rows}, () => new Array(cols).fill(0));
		const assigned = Array.from({length: rows}, () => new Array(cols).fill(0));

		// fixed pattern in the bottom right corner, for sizes where the codewords leave it empty
		if((rows * cols) % 8 == 4)
		{
			matrix[rows - 2][cols - 2] = 1;
			matrix[rows - 1][cols - 1] = 1;
			assigned[rows - 2][cols - 2] = assigned[rows - 1][cols - 1] = 1;
			assigned[rows - 1][cols - 2] = assigned[rows - 2][cols - 1] = 1;
		}

		this.place(rows, cols, bits, matrix, assigned);

		return this.addFinderPattern(matrix, regionRows, regionCols, this.dataRegionRows[index], this.dataRegionCols[index])
			.map(line => line.join(""));
	}
};

/**
 * Encode a text as a barcode
 *
 * @param _code text to encode
 * @param _type barcode type, unknown types encode nothing
 * @param _options rectangular: a rectangular instead of a square Data Matrix
 * @return the modules and the human readable text, null if the text can not be encoded in that type
 */
export function encodeBarcode(_code : string, _type : string, _options : { rectangular? : boolean } = {}) : EncodedBarcode | null
{
	const type = TYPE_ALIASES[_type] ?? _type;
	let modules = "", text = _code;

	if(!_code)
	{
		return null;
	}
	switch(type)
	{
		case "datamatrix":
			const rows = datamatrix.modules(_code, !!_options.rectangular);
			return rows.length ? {rows, text: _code, twoDimensional: true} : null;
		case "std25":
		case "int25":
			text = i25.compute(_code, type);
			modules = text ? i25.modules(text, type) : "";
			break;
		case "ean8":
		case "ean13":
			text = ean.compute(_code, type);
			modules = text ? ean.modules(text, type) : "";
			break;
		case "upc":
			// UPC-A is an EAN 13 starting with 0
			text = ean.compute(_code.length < 12 ? "0" + _code : _code, "ean13");
			modules = text ? ean.modules(text, "ean13") : "";
			text = text.substring(1);
			break;
		case "msi":
			text = msi.compute(_code);
			modules = text ? msi.modules(text) : "";
			break;
		case "code11":
			modules = code11.modules(_code);
			break;
		case "code39":
			modules = code39.modules(_code);
			break;
		case "code93":
			modules = code93.modules(_code);
			break;
		case "code128":
			modules = code128.modules(_code);
			break;
		case "codabar":
			modules = codabar.modules(_code);
			break;
	}
	if(!modules)
	{
		return null;
	}
	return {rows: [QUIET_ZONE + modules + QUIET_ZONE], text, twoDimensional: false};
}
